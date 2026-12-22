# The desktop app reads the sources itself: self-hosted, or hosted by LexCraft

Status: decided, 12 December 2026 (the owners' answers on the plancia, G-761…G-769, are in «Decisions for the owners»).

## The owner's words

Guglielmo, 12 December 2026, in the conversation of the T158 session:

> «L'app raggiunge le fonti scaricando lei stessa gli scraper, che tanto sono open source. Poi con l'abbonamento puoi
> usare i server dell'associazione, con caricamento più veloce. Quindi ci deve essere una versione self-hosed e una
> housed by Lexcraft».

He then chose, from options put to him in the same conversation:
- **Python in the app** (option «Python incluso»): the scrapers of `services/visualex` as they are, started beside
  the local server; not a rewrite in Node, not a first-run download of Python.
- **Scrapers updated on their own** (option «Scraper a parte»): they have versions of their own, and the app updates
  them without waiting for a new app, with a signature and the lawyer's confirmation.
- **Heavy bases on request** (option «Su richiesta»): the Corte costituzionale's index and the Massimario's reviews are
  downloaded or built on the computer the first time the lawyer uses that source, with a warning about their size.

And the priority: «da ora concentriamoci sull'app, faremo uscire prima quella».

## Why

Today the app's local server answers every source route with «serve la rete» unless it has an online origin
(`apps/server/src/local/sources.ts`; G-659, spec 2026-12-03-desktop-sources-token-design). That origin was meant to
be LexCraft's online server, which does not exist yet. So the app installed today (0.3.0) reads no norm and no
decision. With this change it reads them on its own, from the public sources, and the online server becomes an
option for those who subscribe.

## Two modes

| | Self-hosted | Hosted by LexCraft (subscription) |
| --- | --- | --- |
| Who asks the sources | the lawyer's computer, through the scrapers in the app | the association's servers |
| What leaves the computer | the requests to the public sources (Normattiva, EUR-Lex/CELLAR, Italgiure, the Corte costituzionale's open data, giustizia-amministrativa.it, HUDOC…), from the lawyer's own address; the glosse and the anonymous counts only with his switches on (§8) | the search words and the norms read, to LexCraft (as on the web: G-659's consent words) |
| Speed | cold: each text is read from its source the first time | faster: warm caches, indices already built, many readers sharing one copy |
| Heavy bases | on request, on the computer (§5) | on the servers, nothing to download |
| Account | none needed | the lawyer's account, `sources:read` (G-659), with a subscription |

Practice data never leave the computer in either mode (G-621, G-644): the local server's `BODY_FIELDS` keeps only
the fields each source route reads, and that filter stays in front of both upstreams.

## Design

### 1. One seam: the local server's upstream

`sources.ts` already forwards the source routes to one upstream, the online origin, with the body rebuilt from
`BODY_FIELDS`. The change gives it two upstreams:

- **local**: the scrapers' process on this computer, `http://127.0.0.1:<port>`, with a secret (§3);
- **online**: as today (G-659), with the account's token.

The mode is the lawyer's setting («Fonti: sul computer / con LexCraft online»), kept in the local database's settings.
The app asks it at its first start (G-764), saying what each mode sends where; it can be changed in the settings. When the hosted mode is chosen but the account cannot be used (signed out, no
subscription, the server down), the local server says so in words and offers the local mode; it never switches by
itself, so the lawyer always knows where the words go.

Nothing in the web changes: it still calls the same relative routes.

### 2. Python in the app

- **The interpreter.** A relocatable CPython (python-build-standalone, the same minor version as the production image,
  3.12), one per target triple (aarch64-apple-darwin, x86_64-pc-windows-msvc; the Intel Mac if 10.9 of the local-mode
  spec is taken up), its SHA-256 pinned in a script, as `scripts/fetch-node.mjs` does for Node.
- **The packages.** `services/visualex/requirements-lock.txt`, installed from wheels with `--require-hashes`. The
  libraries that shape the text (beautifulsoup4, soupsieve, lxml, pdfminer.six) stay at the production image's
  versions: another release can move one character of `article_text` and drop the anchors after it (root rule 23;
  `tests/test_dependency_lock.py`). Redis is not shipped: the cache is the filesystem, as in the container.
- **Not shipped:** MERL-T, the Massimario's build from the portal, the timing and replay harnesses, the tests.
- **Chromium.** Two things need a browser: EUR-Lex's site when CELLAR does not have the act (an AWS WAF challenge
  answers a plain client) and `/export_pdf`. Chromium is about 150 MB more. Not in the installer (G-765): downloaded
  on request like a heavy base (§5), the first time one of the two is needed, with the size said. Until then an EU act
  is read from CELLAR only and the PDF export says it needs the component.
- **Size.** To be measured on the first build (Python and the wheels on both platforms); the estimate is 60–100 MB
  before Chromium.

### 3. The scrapers' process

- **Started by the shell**, beside the Node local server (`src-tauri/src/sidecar.rs`), with the same discipline: bound
  to `127.0.0.1` only, a port chosen at start and written to the local server, a launch secret written to its stdin,
  never to a file, a log or the environment.
- **Only the local server talks to it.** Every request carries the secret in a header; anything else is refused
  before a route runs. No CORS: the web never calls it directly.
- **Hypercorn, one worker**, as in the container (the rate limiter and the fetch queue live in memory per process).
- **Its data** under the app's data folder: `download/` (the caches, the decision bundles, the indices), and nothing
  else. The persistent cache keeps its prune (2 GB ceiling for Normattiva's pages, the six-hour sweep): on a laptop the
  ceiling may need to be lower, a setting of the shell.
- **Citex** (G-761, «al massimo della sua capacità», with the deduced references on): its weights ship with the
  scrapers' process (263 MB, the 1.1.0 package), so the citations between norms are read on the computer too; on
  request like a heavy base if the installer's weight asks it.
- **PseudoCraft** (G-769: Python in the app, the weight accepted; it replaces G-694's Rust-only plan for the first
  release): it runs in the same bundled Python, its models a heavy base on request. Its own spec covers the practice's
  pseudonymised counterpart (G-771, G-772).
- **Logs** at INFO, in the app's log folder, with the rules of `services/visualex/CLAUDE.md` «What the log holds»: no
  norm, no decision key, no searched word.
- **Egress** unchanged: `tools/egress.py`'s allow-list, the shared client's per-host queues and pauses, the honest
  User-Agent, Italgiure's pinned intermediate.

### 4. Scrapers updated on their own

A source changes its page and the reader breaks: the fix must reach the lawyers in hours, not with the next app.

- **A scrapers bundle**: the `visualex_api` package plus `app.py`, versioned on its own (`scrapers-vX.Y.Z`, a tag of
  lexcraft-core), built by CI from the tag, signed with a key of its own (a GitHub environment secret, as the app
  updater's key, G-673; only the public key in the app).
- **Compatibility.** The bundle states the contract it serves (the routes and their shapes) and the Python packages
  it needs; the app takes a bundle only within its range. A bundle that needs other packages waits for an app update.
- **Rule 23.** A bundle is released only with the text-freeze suites green (`test_decisions_text_frozen.py`,
  `test_eurlex_article_text_frozen.py`, `test_recitals_text_frozen.py`, the articles' anchors in
  `conventions/contract/anchors.json`): a fix to a reader may change what is found, never one character of a text
  already served.
- **The lawyer's click.** The app shows «Aggiornamento delle fonti disponibile: …» with the release's note; nothing is
  installed without the click (as for the app, G-673). The previous bundle is kept: one click goes back.
- **A broken reader meanwhile** answers as today (`fonte_non_raggiungibile`, `SourceChanged`), never a guess.

### 5. Heavy bases on request

| Base | What | Size | How it arrives |
| --- | --- | --- | --- |
| Corte costituzionale | the open-data bundles (1956 to today) and the word index built from them (`corte_cost_search.py`) | ~450 MB of index, measured 12 December 2026 | the first search of that court: the bundles are downloaded from the court's site and the index built on the computer (21 s measured), with the size said first |
| Massimario's reviews | the store `rassegne-v2.sqlite3` | ~295 MB | built on the computer from the portal, slowly (G-766): the build's `--portal` mode, paced (≥ 1.5 s a request, a 403 or 429 a stop and a later retry), volume by volume in the background, the panel showing what is built so far. Nothing of the Office's prose is distributed by us |
| Chromium | the browser for EUR-Lex's fallback and the PDF export | ~150 MB | the first time either is needed |

Each one: a question before the download, with the size; the progress; a place in the settings to see what is on the
computer and to remove it.

### 6. Learn and the personal data's synchronisation (G-763, G-773)

Learn is the same in the web and the app. The lawyer's personal study (cards, own traces, progress) and the official
traces (from the database, shipped with the app's releases) live in the app; the web holds the shared part (corrections
shared, discussions on traces, shared cards and traces). The personal part moves between devices three ways, the same
as the sources: automatically with the lawyer's own LexCraft server (self-hosted), with the subscription (the
association's cloud), or by hand with a JSON file (export and import).

### 7. Hosted by LexCraft

The path of G-659, unchanged: the account, `sources:read`, the token in the shell. What the subscription adds
(faster loading, shared caches, nothing to download) is a property of the server, not of the app. The subscription's
check (a scope, or a claim the gate reads) belongs to the billing design, not here.

### 8. Three choices, each the lawyer's (13 December 2026)

Guglielmo, 13 December 2026, answering the question of core #904 (relayed by the orchestrating session):

> «diamo la possibilità granulare di attivare o meno le glosse, così come fare lo scraping locale o meno. Chiediamo
> anche dati anonimi di tracciamento, che ci dicono solo che la norma è stata cercata ma non conserviamo da chi».

So the app asks three separate questions at the first start, and offers each again in its settings:

| Choice | Values | Before the answer |
| --- | --- | --- |
| Where the sources are read | on the computer / with LexCraft online | as before the choice existed (online when the build names an origin, else «serve la rete») |
| The community's glosse read online | yes / no | as before, except with the sources on the computer: not read |
| Anonymous counts of the norms looked up | yes / no | **off** |

The local server keeps them in `_lexcraft_meta` (`sources_mode`, `glosse_online`, `anonymous_counts`), takes them only
from the shell (`sources-mode=`, `glosse-online=`, `anonymous-counts=` on stdin), and says them back after READY and
after each change (`LEXCRAFT_SOURCES_SETTINGS mode=… glosse=… counts=…`). It never changes one by itself.

**The anonymous counts, two binding points:**
1. **Optional and off** until the lawyer turns them on; turning them off stops them at once. No count is sent before
   his answer, and «Più tardi» is no answer.
2. **What the server keeps:** the norm and the day, added up. Never the address the count came from, the account,
   the device or the precise time; no identifier that ties two counts to one person. The server counts on arrival
   and keeps only the totals per norm and day. This lifts the rule «no searched word» (`services/visualex/CLAUDE.md`,
   «What the log holds») for the norm alone, and only for those who turned the counts on.

The sending itself waits for the online server that receives it (it does not exist yet): PR 1 keeps the choice only.

## Security points the review attacks

| Attack | Answer |
| --- | --- |
| Another process on the computer calls the scrapers' port | The launch secret on every request; bound to 127.0.0.1. |
| A web page calls the scrapers' port | No CORS headers; the secret is never in the page. |
| A tampered scrapers bundle | Signature checked before it is unpacked; a bundle outside the app's range refused. |
| Practice data reaching a source | `BODY_FIELDS` in front of both upstreams, as today; tested per route. |
| A scraper update moving a character of a text | Released only with the freeze suites green; the previous bundle kept. |
| An address off the allow-list | `egress.py` and the redirect guard, as in the container. |
| A glossa's request naming the article read | Sent online only with the lawyer's switch on, or before his answer when the sources are read online (§8). |
| An anonymous count telling who read what | Off until turned on; the server keeps the norm and the day, added up, nothing that ties a count to a person (§8). |

## The pull requests, in order

1. **Core: the local upstream.** `sources.ts` with the two upstreams and the setting; the scrapers' process mode of
   `services/visualex` (secret, port at start, data folder, log folder), with tests. The web untouched.
2. **App: Python and the scrapers in the app.** The fetch script for CPython and the wheels, the build of the bundle
   into `src-tauri/resources`, `sidecar.rs` starting and stopping the second process, the setting in the menu. Both
   platforms in CI.
3. **Core and app: the scrapers' updates.** The bundle's release workflow, the signature, the app's check and the
   click.
4. **Heavy bases on request**, one at a time: the Corte costituzionale first (its index exists), then Chromium, then
   the reviews if question 3 allows it.
5. **Hosted**: when the online server exists.

## Decisions for the owners (answered on the plancia, 12 December 2026)

- G-764 the mode at the first start: asked to the lawyer. G-765 Chromium: downloaded when needed, its size said.
- G-766 the Massimario's reviews: built on the computer from the portal, slowly. G-767 the caches' ceiling on a
  laptop: 1 GB, changeable in the settings. G-768 Intel Macs: not before the first release.
- G-761 citex in the self-hosted app with its weights («ABbiamo già chiuso quel tema, non siamo in conflitto con
  anthropic»). G-769 PseudoCraft in Python in the app, the weight accepted.
- G-762 the order: these sources first; the small defects of the owners' memo of 19:44 in parallel; then a spec each for
  the single Quadro and for the accounting.

## Not in this change

Billing and the subscription's check; the online server's deployment; MERL-T in the app.
