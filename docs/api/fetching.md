# How a source is reached: the shared client, hosts, browser, caches, PDF export (`services/visualex`)

## The shared HTTP client

`http_client.py` (the shared throttled aiohttp client — TLS verification on; one queue per
source host (owner, G-647): `HTTP_MAX_CONCURRENCY` requests at once and `HTTP_MIN_INTERVAL`
between two toward each host, as the one queue gave every source before, so Normattiva keeps
its 3 and its half second and no other source waits behind it (an EU article cold behind 12
c.c. articles: 17.0 → 1.0 s, T133); keyed by host, so callers naming a host differently share it;
`request(..., session=s)` sends one request on the caller's own session, for a page that
opens only with the cookies of the page before it, with the same rate limit, host check
and retries; `request(..., max_retries=n)` lowers the retry budget for a caller that paces
itself, `None` keeps `HTTP_MAX_RETRIES`; once the budget is spent it gives up at once,
without the backoff or the `Retry-After` no attempt would follow — but a rate-limit
answer (503) that states a `Retry-After` pauses its site for that wait, so the
next request to the same source, from any caller, waits it out first, or is refused at
once when more than `MAX_PAUSE_WAIT` (30 s) is left; our own backoff never pauses
the source. **A refusal (403, 429) is never sent again by the call that got it**
(`services/source_pause.py`): a 429 pauses the whole site, for the `Retry-After` it states (an hour
at most) or a minute, doubled when it repeats within ten minutes, up to `SOURCE_REFUSAL_PAUSE` (600 s;
HUDOC half an hour); a 403 pauses that request alone for those 600 s. When a site refuses two different
requests and answers none in between, its home page is asked once: only if that is refused too does the
whole site pause, so neither a forbidden page nor two searches whose words a firewall dislikes turn a
source off for everyone. A text still in the cache goes on being served during a pause. A site is its host and port, whatever its readers call it. The
pauses are in the shared cache (`source_pauses`), so every process on it stops together, and hold a
digest of the request, never its address. The caller gets a `SourceRefusedError`; the answer is a
503 that says when to ask again: `code: source_refused` and `retry_at` for a law, `riprova_alle` in a
decision's or a measure's `fonte_non_raggiungibile`, both an instant in UTC. **`SOURCES_OFF`** (the environment; today `giustizia_amministrativa` alone,
`SUSPENDABLE_SOURCES`: another source needs its pages to say it first, and an unknown name stops the start) is the owners' switch: no request to that source leaves, what is in the cache is still
served, and the answer carries `sospesa: true`. It never goes back on by itself.
Identical GETs sent while one is in
flight share it (`tools/single_flight.py`): one request reaches the source, every caller
gets its answer or its error, and nothing outlives the run; a request on the caller's own
session or with a body always goes alone. `NormattivaScraper.get_document` and `get_tree`
join their concurrent misses the same way, beneath their memory caches, so fifty readers
of one cold article cost one page and one parse (measured: 79 requests to Normattiva → 2,
T133); a tree's followers get a deep copy).

## Brocardi, switched off

- `brocardi_scraper.py` is **switched off**: Brocardi is no longer a source
  (D-078). No route calls it, no answer carries `brocardi_info` or
  `brocardi_error` (a client's `show_brocardi_info` is ignored),
  `/fetch_brocardi_info` answers 410, and its hosts are out of
  `ALLOWED_HOSTS`, so `ThrottledHttpClient` refuses them. The scraper, its
  tables in `map.py`, its tests and fixtures stay until they are deleted.
- `map.py` also holds `BROCARDI_CODICI` (label → page, one row per source at
  brocardi.it/fonti.html) and `find_brocardi_url(tipo, numero, data)`, which
  `brocardi_scraper.do_know` asks — unused since Brocardi was switched off (D-078). The lookup is **by identity**: every label
  embeds the act's extremes ("Statuto dei lavoratori(L. 20 maggio 1970, n.
  300)"), `parse_brocardi_estremi()` reads them once into (tipo esteso, anno,
  numero), and a norma matches only its own triple — the year is what tells
  D.lgs. 81/2008 from D.lgs. 81/2015, so without one the number must be unique
  for that tipo. Only the labels without extremes (Costituzione, Preleggi,
  CCNL) match by name, and they win: Preleggi share the codice civile's R.D.
  262/1942. Codici go through the extremes of their Normattiva URN, which is
  how "codice in materia di protezione dei dati personali" reaches the page
  Brocardi calls "Codice della privacy". **Never match a label as a
  substring**: `do_know` used to look for "D.lgs. 2001-06-08, n. 231" inside
  "(D.lgs. 8 giugno 2001, n. 231)", so no act outside the codici ever got its
  dottrina and massime (69 of 100 sources). An act that is not on Brocardi
  returns `None`, never the nearest label.

## The browser

- `sys_op.py` — `PlaywrightManager` singleton (browser pooling), reached through
  `get_playwright_manager()`
- `browser.py` — Playwright imported only when a browser is needed (`async_playwright()`), and
  `BrowserUnavailable` where it is not installed: the desktop app ships without it and downloads
  it on request (G-765). The container installs it as before

## The hosts allowed

- `egress.py` — `ALLOWED_HOSTS` plus `is_allowed(url)`, checked in
  `ThrottledHttpClient.request`; it refuses a backslash, a control character,
  credentials before the host and a scheme other than http(s), which Chromium would
  read as another host than `urlparse` does. `tests/test_egress_allowlist.py` fails the
  build when a URL literal names an undeclared host. The runtime check covers
  every `ThrottledHttpClient` (the shared one and the decision readers' own)
  and the check before EUR-Lex's browser (`eurlex_fetch.fetch_with_playwright`, for the
  scraper and the tree alike) — `SECURITY.md` lists what it does not cover (the PDF
  export's Playwright, what a page then loads); the client re-checks every redirect before it
  follows it (`http_client.redirect_guard`, on every session `new_session` makes).

## Italgiure's certificate chain

- `tls.py` — the verifying SSL context for Italgiure, which serves an incomplete chain:
  the missing intermediate ships in `tools/certs/` and is trusted only under its SHA-256
  pin. Never "simplify" it into turning verification off (`tests/test_tls_italgiure.py`
  fails).

## The caches

- `redis_cache.py` + `cache_manager.py` — Redis cache with automatic
  filesystem fallback; startup warns when Redis is disabled or missing. The filesystem
  cache deletes an expired entry only when its key is read again, so a namespace nobody
  sweeps only grows. The Normattiva pages (2.6 MB for an article of a code) are pruned at
  start and every six hours with the decision caches (`prune_normattiva_cache`): the
  expired pages go (G-344: `get` refuses them anyway, so the scraper and
  `normattiva_validity` never read one), then the pages not read for 30 days and the
  least recently read down to 2 GB (G-338), a ceiling for a longer TTL or a busy day. A
  read refreshes the file's modification time, which is what `prune` reads; the TTL
  still counts from the write. `sweep_expired` reads an entry's write time from its
  first bytes (`_HEAD`), not by decoding a 2.6 MB page. An entry is written to
  `<digest>.<random>.tmp` and renamed over `<digest>.json` (`os.replace`), so a reader or
  a sweep never meets one half written; a temporary a crash left goes after an hour.
  An entry may carry a lifetime of its own (`set(key, value, ttl=)`, written in its head
  after the timestamp and read by `get`, `stamp` and the sweep; an entry without one keeps
  the namespace's): a Normattiva page at a date at least 30 days before today in Rome
  (`!vig=<day>`) or of the original (`@originale`) is kept 30 days, as the decisions are
  (owner, G-648, G-653: Normattiva consolidates an amendment days or weeks late, so a more
  recent date keeps the day;
  `normattiva_scraper.dated_page_ttl`, `store_page`), but only once the extractor found the
  article's text in it (a part's page once `_part_text` checked it); the text in force and a
  text at today keep `PERSISTENT_CACHE_TTL`, since the next version may come into force tomorrow,
  except the text in force of an article of the Costituzione, c.c., c.p., c.p.c. and c.p.p.
  (a whole page once the extractor found the text in it; a fragment and its extras), as a request
  naming the code writes it, with its annex: `CODE_ARTICLE_TTL`, 8 days
  (`code_article_ttl`, owner 17/12/2026). Another machine reads those codes again every week, and
  a whole code the night its act's update date changes, and lays them in this cache (T195).
  `stamp(key)` reads an entry's write time from its head (None when `get` would answer
  nothing; it counts as a use for the prune): it names the stored value. `tools/page_memo.py`
  keeps, in memory and bounded, what a stored page says under that stamp, so a Normattiva
  page's validity (`read_validity`, keyed also by the article, the day asked and today, which
  its state is judged against) and its update notes and parts (`_page_extras_for`, keyed by
  the article; a part's page goes the old way) are computed once per page, not at every read
  (T133: a warm read of an article of a code 44 → 1.6 ms). A page written again has a new
  stamp; a backend without stamps (Redis) reads the page every time. An EU article's text is
  kept the same way (`EurlexScraper._article_text`, keyed by the article): the act's page
  is parsed once per stored page, in a thread, not at every article read (the GDPR's 824 KB
  page, about 100 ms each; warm 103 → 0.7 ms); a copy that is no act's page goes the way
  `_read_page` goes, in a thread too, as the recitals do at every read

## The timing harness and the load tests

**Timing harness** — `scripts/collector_timing.py` runs a fixed list of real requests
in-process, cold then warm, and prints where each one's time goes (network per host, our
throttle and retry waits, parsing, Playwright, cache); `--compare <earlier run>` checks the
returned article and decision texts byte for byte (root rule 23). It talks to the real
sources: a few runs, never a loop, never on the deployment host. `--record <dir>` keeps every
source answer (a scratch folder, never git: decisions carry personal data); `--replay <dir>`
answers from them. Load tests run only on recorded answers: `scripts/replay_server.py` is the API
as production runs it (Hypercorn, one worker) with every request answered from the recording
after its recorded latency (`replay_net.py`, the one door every collector uses,
`aiohttp.ClientSession`), and `GET /__replay/stats` counts what would have reached each source;
`scripts/replay_load.py` sends N users at once (`warm`, `cold-same`, `cold-distinct`) and prints
the percentiles, reads per second and source requests per 100 reads. Baseline, targets and plan:
`docs/superpowers/specs/2026-11-28-collectors-speed-design.md`.

## `/export_pdf`

- `/export_pdf` — PDF via Playwright (`services/pdfextractor.py`; rejects non-Normattiva URNs — SSRF guard). Without Playwright (the desktop
  app before the download, G-765) a 503 `{"esito": "componente_mancante", "componente": "chromium"}`. An
  undated URN is exported as the text in force today, `!vig=<today>` in Europe/Rome
  (`export_url`, G-355); a dated one or `@originale` as asked, and a day after today is a
  400, as for an article. The file is cached in `download/` under the act's authority, type,
  date, number, annex and version, each in its place joined by «_», which no part of a URN
  holds (`urn_to_filename`); a name over 150
  characters is a 400, never cut. The PDFs there older than two days are deleted on the
  six-hour sweep (`sweep_exported_pdfs`, top-level `.pdf` files only)

## `/health/detailed`

- `GET /health/detailed` — probes Normattiva, EUR-Lex's site and CELLAR **for
  real**, on the shared client, one request each and no browser (CELLAR is asked once more, a
  second later, before it is an `error`: EUR-Lex's site always answers `challenge`, so CELLAR alone decides).
  Each probe has a `source` of its own, so a Retry-After from one never holds another. `services.eurlex` is
  `error` only when both EU hosts are down (the acts are read from either), and carries each
  one's own state: `eurlex` (`ok`, `challenge`, `error`) and `cellar` (`ok`, `error`: the
  GDPR's CELEX answers its 303). One result is cached
  for `HEALTH_DETAILED_TTL` seconds (120; one with a source down for `HEALTH_ERROR_TTL`, 30, at most;
  `cache_ttl_seconds` says which) behind an `asyncio.Lock`, so N
  concurrent cold callers run one probe; the body carries `cached` and the
  status stays 503 while a source fails. Never wire it to a tight loop

## A path built from the URN is untrusted (gotcha 30)

30. **A path built from the URN is untrusted.** The guard on `/export_pdf` checks the
    host (`normattiva.it`), so everything after it is the caller's: `;../../x` used to
    become a directory part of the cached PDF's path, read from and copied to.
    `urn_to_filename` now returns a bare file name (`[A-Za-z0-9._-]`, never hidden), and
    `pdf_cache_path(urn, directory)` is the only way a cache path is built: a file
    directly inside `download/`. The name is read from the query of a `/uri-res/N2Ls`
    address alone (`_exported_urn`; any other path, a path parameter or a fragment is a 400):
    the browser reads the path too and resolves its `..`, so a name read from anywhere in
    the address let one act be cached, for everyone, under another's name. The query is
    read whole against a strict grammar (`_EXPORTABLE_URN`: one URN, one version marker)
    and the browser opens the address rebuilt from it (`export_url`). Each export
    downloads to a name of its own (`export-<uuid>.pdf`) and is moved to the cache name, so
    two exports at once never take each other's file. Any new path derived from a request
    goes through the same kind of gate; `tests/test_pdf_cache_path.py` lists the attempts.
