# Python API — services/visualex

Loaded when Claude works in this folder; the root `CLAUDE.md` holds the repository-wide rules.

The Quart service that reads the public sources: Normattiva, EUR-Lex and CELLAR, the courts, the
authorities (Garante privacy, CONSOB) and the Massimario. It serves texts, trees, URNs, citations and
searches; accounts and stored notes are `apps/server`'s. Production runs `asgi.py` under Hypercorn, the
desktop app `local_app.py`, development `python app.py` (one application, `app.py`, `NormaController`).

This file holds what every session here needs. The detail is in `docs/api/`, one file per topic (index at
the end): read the topic's file before changing its code.

## Commands

From `services/visualex`:

```bash
.venv/bin/python -m pytest tests/ -q            # the suite, live tests left out: it has no network (`conftest._no_network`)
.venv/bin/python -m pytest tests/ -q -m live    # against the real sources: a few runs, never a loop
.venv/bin/python app.py                         # development server, 127.0.0.1:5000
```

After a change to the decisions' or measures' readers, run also the `_local` tests where the private
fixtures are present. Adding or changing a dependency: `requirements-lock.txt` pins the versions the frozen
texts were produced with (`tests/test_dependency_lock.py`).

## Layout

- `app.py` — the controller: routes (`setup_routes`), handlers, `_error_response`
- `visualex_api/services/` — one reader per source (`normattiva_*`, `eurlex_*`, `akn_*`, `decisions/`,
  `authorities/`, `massimario/`), `citex/`, `readings/`, `http_client.py`, `pdfextractor.py`
- `visualex_api/tools/` — models, URNs, trees, parsing, act tables, caches, egress, logging

Critical, read before editing: `app.py`, `tools/norma.py` (models), `tools/text_op.py` (parsing and dates),
`tools/sys_op.py` (browser pool), `services/*_scraper.py` (fragile HTML parsers).

## Rules whose breach shows no error

- **Served texts are frozen (root rule 23).** Notes and highlights are anchored to their characters. It
  covers an article's `article_text`, a recital's text, a decision's blocks and a measure's text. A reader may
  add or move `\n`, and for decisions move a boundary between blocks; it never changes another character. When a
  frozen-text test fails the reader is wrong: never re-record its golden (`tests/test_*_text_frozen.py`).
  Consolidated EU markup has no such guard, so nothing would tell you.
- **`norma_data` is the key of stored notes.** The web keys notes and highlights on its act fields, date, `allegato`,
  `numero_articolo` and `parte` (`buildItemKey`). Changing how one is written or completed, even to correct it, orphans
  the notes made under the old value.
- **The Akoma Ntoso export is never the display text**: it transliterates every accent. It gives structure,
  and a last-resort text marked `text_source: "akn"`, which is never cached, anchored to, compared or ingested.
- **A change in the shape of what a reader returns raises the version in its cache key**, or the old entries
  are served for up to 30 days. A shape change only: characters stay as they are.
- **Never guess an act, an article, a date or a version.** An unknown name resolves to nothing, an ambiguous
  one is asked, a regional or provincial law is never read as a State law, a year whose act is not certain
  stays a year. Which version came back is read from the page, never from the request (gotcha 31).
- **A source that fails is not «not found».** A timeout, a refusal, a page the reader does not know or a list cut
  short is `fonte_non_raggiungibile` (503) or `non_verificabile`, never an empty list or `inesistente`, and is
  never cached. That is the form of decisions, measures and searches; the article routes answer an error with its `code`. Two
  routes do answer empty: `/fetch_rubriche` (always 200) and `/fetch_act_fingerprints` (`available: false`: the caller
  refetches everything, never concludes that nothing changed).
- **Sources are asked gently.** Every request goes through `ThrottledHttpClient` or the source's own gate
  (`SiteGate` for the authorities, HUDOC's and the Massimario portal's pace). Never lower an interval, never
  retry after a 403 or a 429 outside those rules: a source can block the server.
- **Egress and TLS.** Every host is in `ALLOWED_HOSTS` (`tools/egress.py`) and checked by the shared
  client, redirects included, and before EUR-Lex's browser. Not covered: what a page then loads and the PDF export's
  browser (`SECURITY.md`). TLS verification stays on; Italgiure's missing intermediate is trusted by its
  SHA-256 pin only (`tools/tls.py`).
- **What a request holds is untrusted**: a path built from it (gotcha 30), an address (`/fetch_tree` receives
  the caller's URL), a search word (never as Solr, SPARQL or FTS5 syntax). An authority's page is opened only
  at the address a search gave, never at one built here.
- **This API has no login of its own.** The ingress checks it. An internal route stays out of the Caddyfile's
  `@legal` list (`/citations_register`, `/citations_forget`, `/citations_community_keep`,
  `/parse_decision`, `/resolve_act_dates`, `/fetch_massimario`, `/massimario/volume/…`).
- **Personal data.** Decision texts carry what the source left. The cached copies expire and are swept
  (`sweep_decision_caches`); recorded answers and real pages stay out of git (`fixtures/**/private/`, a scratch
  folder for `collector_timing.py --record`). The Massimario's prose is never in the repository either. Users' texts
  read by citex are deleted when forgotten (`docs/api/citex.md`).
- **No Redis in the deployed scrapers.** MERL-T's queues there are pickled objects: write access is code
  execution in its worker. The cache is the filesystem.
- **One worker.** The rate limiter, the per-host queues and the source pauses live in the process's memory.
- **`ALLOWED_ORIGINS` unset means localhost only**, and `TRUSTED_PROXIES` must be 1 behind the ingress (0
  gives every client one rate-limit bucket; more than the real number lets a caller choose its own).

### What the log holds

The route, the outcome and counts. Never what a request asked for (G-621, G-678): the norm someone
reads, the decision they open and the words they search say what a lawyer is working on.

- **Never, at any level:** a request's body as it came (it can hold what the client should not have sent,
  such as a dossier's or a file's name), or a text (an article's, a decision's, a document's).
- **At INFO and above, which is what the deployed app writes:** no act, number, article, date, URN
  or address of a norm, no key of a decision, no searched word, no file name built from them. A
  line that helps in development says the same at debug beside it (`log.info("Fetching Normattiva
  document")`, then `log.debug(..., norma=...)`).
- **A failure is `**failure(exc)`** (`tools/failure_log.py`): the exception's class and the frames
  it crossed, as «file:line function». Never its message, `log.exception` or `exc_info`: an
  aiohttp error carries the address it could not reach, a source's error the query it was sent, a
  refusal the norm it refuses («Articolo … non presente in …»), and a traceback ends with the
  message. A message made of this service's own fixed words (`PdfRefused`) may go as `reason`.
- **The deployed app logs at INFO** only because the root logger's first configuration, by a
  module `app.py` imports, asks for INFO; `app.py`'s own `basicConfig(DEBUG)` comes later and
  changes nothing.

Tests: `test_request_logs.py` runs the reading routes, `/parse_query`, `/search_decisions`,
`/export_pdf` and `/extract_citations` with the network faked under the shared client and reads
what was written; `test_fetch_norm_links_logs.py` and `test_parse_query_batch.py` do the same for
their routes; `test_log_lines_guard.py` reads every log call in the source (the names a field may
have, no traceback, counts only in an interpolated message) and checks the deployed level.

For the same reason a route that takes a norm read or searched words is POST only: an address ends up in
access logs.

### Async rules

Every scraper method and route is async. Never block the loop: blocking I/O and long CPU work (the parse of a
page or of an export, a regex over a whole text) go in `asyncio.to_thread()`. Playwright is async throughout.

## Adding things

- **An endpoint** — a route in `NormaController.setup_routes()`, an async handler, `await request.get_json()`,
  `jsonify()`, failures through `_error_response` (or a fixed `esito` body). Then every place that names routes: for a route the browser calls,
  `conventions/contract/legal-paths.json` first (a pull request in lexcraft-contracts), then the ingress's `@legal`
  (`infra/ingress/Caddyfile`), which must equal it, the price in `apps/server/src/middleware/scrapeGate.ts`
  (1 point by default), `SOURCE_ROUTES` and `BODY_FIELDS` in `apps/server/src/local/sources.ts`, and Vite's
  proxy (`app/vite.config.ts` in lexcraft-web). An internal route goes in none of these, and its name must not start with
  a path of `@legal`: each is a prefix match, so it would be public. One the desktop's core needs goes in
  `CORE_ONLY_ROUTES` (same file as `SOURCE_ROUTES`), a security change.
- **An error** — a class in `tools/exceptions.py` with its `code`; the web words its notice from the code.
- **A scraper** — a class in `services/` with async `get_document(normavisitata) -> Tuple[str, str]`, the act type
  in `NormaController.get_scraper_for_norma()`, `tools/map.py` if needed, its host in `ALLOWED_HOSTS`.
- **A browser page** — `browser = await get_playwright_manager().get_browser()`, `page = await browser.new_page()`,
  and close the page yourself. The manager owns the browser: never close it.
- **An environment variable** — `tools/config.py`, `services/visualex/.env.example`, the Compose module that passes it
  (`infra/compose.scrapers.yml`, `infra/compose.citex.yml`; a key that is only in `infra/.env` does not reach the container), `docs/api/running.md`.

Routes are POST with a JSON body unless the topic file says otherwise. Request fields are `act_type`, `act_number`, `date`; `norma_data` in the answers has `tipo_atto`,
`numero_atto`, `data`. Map them, don't assume.

## Shared utilities — check before writing a new one

Duplicating any of these is a defect. In `visualex_api/tools/` unless a path is given.

| Need | Use |
| --- | --- |
| A URN; a request's date | `urngenerator.py`: `generate_urn`, `complete_request_date` |
| Identity and citation of a source | `sources.py`: `normalize_norm_urn`, `eu_identity`, `cite_article`, `cite_act` |
| An act's name; a typed query | `act_resolver.py` (`resolve_atto`), `norm_query.py` (`read_norm_query`), `nl_parser.py` |
| Citations in a text; the clause after an article | `citation_linker.py`; `article_clause.py` |
| Ordinal suffixes; comparing article numbers | `article_suffixes.py`; `normalize_article_key`, `comparable_article_key` (`services/akn_parser.py`) |
| Act tables, a code's URN | `map.py`: `codice_urn` (case-insensitive), `act_default_annex` |
| An act's tree; article input | `treextractor.py` (`get_tree`); `text_op.py` (`parse_article_input`) |
| HTTP; joining identical work | `services/http_client.py` (`http_client`); `single_flight.py` |
| Caches; what a stored page says | `cache_manager.py`; `page_memo.py` |
| A browser | `sys_op.py` (`get_playwright_manager`), `browser.py` |
| A failure in the log; a client's address | `failure_log.py`; `client_ip.py` |

Tables with copies elsewhere, held together by golden files and tests: `article_suffixes.py`, `ANNEXED_ACTS` and
the siglas in `map.py`, `act_identity.py`, `sources.py`, `decisions/tar_seats.py`. A change starts in `conventions/`
where it has a file there.

## Gotchas

The numbers are quoted in code comments; 23 is the root file's rule.

1. **Scraper fragility** — every scraper depends on third-party HTML. Breakage means the site changed:
   update selectors, not logic.
2. **Async context** — never block the event loop: a code's page takes up to 279 ms to parse, a 10 MB AKN
   export about 250. Both run in
   `asyncio.to_thread()` (`estrai_testo`, `parse_normattiva_tree`, `parse_eurlex_tree`, `parse_akn`).
3. **Rate limiting** — per IP, configured in `config.py`; 429 when exceeded.
4. **Playwright** — PDF export and the EUR-Lex fallback only (`playwright install chromium`), always through
   `PlaywrightManager`. The desktop app ships without it: handle `BrowserUnavailable`.
5. **Dates** — `complete_date_or_parse` writes a synthetic `YYYY-01-01`, for URNs only; never show it, never look
   it up. A norm's date in a request goes through `complete_request_date`; not in a loop, a miss is not cached.
6. **CORS/proxy** — in development Vite proxies to this API: check `vite.config.ts` in lexcraft-web.
7. **Annex handling** — codes, and the acts of `ANNEXED_ACTS`, carry a default annex in the URN
   (`create_norma_visitata_from_data()`); it is never named in a citation. `annex: ""` asks for the enacting text.
8. **Selenium is gone** — Playwright only; `WebDriverManager` is an alias of `PlaywrightManager`.
9. **Article ids (`-bis` / `-ter`)** — the tree and the scraper spell them differently (`"1-bis"`, `"1 bis"`):
   compare with `comparable_article_key`, never `==`; in the web `findArticleByNormalizedId`, then `getUniqueArticleId`.
24. **A missing article gets you a different one.** Normattiva answers a request for a nonexistent article with
    the act's art. 1 and HTTP 200. The existence check in `create_norma_visitata_from_data` turns that into a
    404; it fails open, so an outage is never «does not exist». Normattiva numbers an act's annexes by position,
    not as the act names them, and that number is the identity.
30. **A path built from the URN is untrusted.** `/export_pdf`'s guard checks the host; the rest is the caller's.
    `pdf_cache_path(urn, directory)` is the only way a cache path is built, and the browser opens the address
    rebuilt by `export_url`. A new path derived from a request needs the same gate (`tests/test_pdf_cache_path.py`).
31. **The window a page states is the only statement of which version came back.** `data_versione` echoes the
    request; Normattiva answers a date after today with the current text and no sign. Read
    `normattiva_validity.py`'s window, and say nothing when the page cannot be read.
33. **A decision found is not a text found.** Italgiure may answer with its own notice («in fase di
    oscuramento») in place of the text: `testo == {}` and `testo_assente`. Never pass a notice on as the court's
    words, and never present an empty record as the source's anonymisation.

## Topics

| When you touch | Read first |
| --- | --- |
| The HTTP client, allowed hosts, TLS, browser, caches, `/export_pdf`, `/health/detailed`, the timing harness, Brocardi (switched off, D-078) | `docs/api/fetching.md` (egress, URN paths, load tests on recordings only) |
| Normattiva's pages, fragments, trees, AKN export, update notes, split articles, `/fetch_tree`, `/fetch_rubriche`, `/fetch_act_fingerprints`, the existence check | `docs/api/normattiva-pages.md` (frozen text, a part is never stored as part 1) |
| `/fetch_article_text`, `/stream_article_text`, `/fetch_all_data`, the request, `validity`, `upcoming`, `commi`, `illegittimita_costituzionale`, error codes | `docs/api/article-answers.md` (which version is served, under which key) |
| EU acts, consolidated texts, `/fetch_recitals`, `eu_dates` | `docs/api/eu-acts.md` (frozen text) |
| `/parse_query`, `/parse_query_batch`, `/extract_citations`, `/fetch_alias_catalog`, act tables, aliases, regional laws, labels | `docs/api/names-and-citations.md` (never guess; a batch's strings are confidential) |
| Dates of acts, `/resolve_act_dates`, `/fetch_norm_links` | `docs/api/dates-and-addresses.md` (never log a norm) |
| `/fetch_decision`, `/fetch_decision_pdf`, `/parse_decision`, a court's reader | `docs/api/decisions.md` (frozen text, cache versions, personal data) |
| `/search_decisions`, `/search_eu_case_law`, `/search_corte_cost_massime` | `docs/api/decision-search.md` (query syntax, incomplete lists) |
| `/fetch_measure`, `/search_measures`, Garante, CONSOB | `docs/api/measures.md` (the gate, frozen text) |
| The Massimario: portal, store, `/fetch_rassegne*`, `/search_rassegne` | `docs/api/massimario.md` (schema versions, rights) |
| citex, `/extract_citations_spans`, `/citations_*` | `docs/api/citex.md` (users' texts, deletion) |
| Environment, container, `local_app.py`, the reading counts | `docs/api/running.md` (launch secret, no readers' data) |

The Massimario store's keyword index folds accents both ways, and its limits (8 words, 200 characters)
bound the slowest search, eight three-letter starts at about 220 ms: `docs/api/massimario.md`, «The store».

When a topic file and the code disagree, fix the file in the same change. New detail goes in the topic file (or a
comment beside the code); this file takes only what every session in the area needs, and stays under 20 KB.
