# Running the service: environment, container, desktop process, reading counts (`services/visualex`)

## Configuration module

- `config.py` — rate limiting, cache size, Redis (`REDIS_ENABLED`, `REDIS_URL`)

## Environment variables

## Environment Variables

**Python API** — `HOST` (`127.0.0.1`: `python app.py` in development serves this machine alone; `start.sh` passes `0.0.0.0` when `MERLT_ENABLED=true`, since MERL-T's containers reach it from the Docker network; production runs `hypercorn asgi:app`, which binds inside its container), `PORT` (`5000`), `REDIS_ENABLED` (`false`;
filesystem cache when off, warned at startup), `REDIS_URL`,
`REDIS_CACHE_PREFIX` (`vlx`), `PERSISTENT_CACHE_TTL` (`86400`),
`HTTP_MAX_CONCURRENCY` / `HTTP_TIMEOUT` / `HTTP_MAX_RETRIES`,
`ALLOWED_ORIGINS` (**unset means localhost only — production must set it**),
`RATE_LIMIT` / `RATE_LIMIT_WINDOW` (`1000` / `600` per IP),
`MAX_ARTICLES_PER_REQUEST` (`150`, G-473 — the most articles one request may expand to, after
deduplication; above it `parse_article_input` answers `kind: "too_many"`, a 400; the web's
dossier «Apri tutto» pages its groups at the same number),
`STREAM_SECONDS_PER_ARTICLE` / `STREAM_MAX_SECONDS` (`30` / `5400` — the time budget of
`/stream_article_text`: articles × allowance, at least 60 s, at most the cap; past it the stream
ends with a line `{"kind": "time_budget", "missing": [...]}`. Without it Quart's
`RESPONSE_TIMEOUT` (60 s) closed the body with a 200 and no error),
`TRUSTED_PROXIES` (`0` — how many reverse proxies sit in front; `X-Forwarded-For` is
believed only that far, and not at all at 0), `VISUALEX_LOG_FILE` (unset keeps
`norma.log` / `visualex_api.log` in the working directory; **empty** means console
only, which a read-only container needs),
`AKN_ENABLED` (`true` — kill switch for the whole Akoma Ntoso path, read at
call time), `AKN_CACHE_MAX_ACTS` (`40` — parsed article indexes held in memory;
a few tens of KB for an ordinary act, a few hundred KB for a codice because of
the per-article fingerprints), `HEALTH_DETAILED_TTL` (`120` — seconds the
`/health/detailed` probe is cached, read at call time), `RASSEGNE_STORE` (unset:
`data/rassegne-v<schema>.sqlite3`; a file path for another store), `READING_COUNTS`
(unset: off; `on` counts the norms read, below), `READING_COUNTS_STORE` (unset:
`data/letture.sqlite3`). Template in
`.env.example`.

Runtime dependency worth knowing: `lxml` (`requirements.txt`) is what the AKN
parser uses; it ships a `cp314` wheel, so installing it needs no compiler.

## Container image

## Container image

`services/visualex/Dockerfile`, built from the **repository root** (it reads
`version.txt`): `docker build -f services/visualex/Dockerfile -t visualex-scrapers .`.
`infra/compose.scrapers.yml` is the module that runs it.

- **Hypercorn, one worker** (`asgi:app`). The rate limiter and the fetch queue keep their
  state in memory, per process: more workers would each have
  their own. `python app.py` is still the development server.
- **It mirrors the repository layout** (`/repo/services/visualex`, `/repo/version.txt`)
  because `/version` and the `data/` and `download/` paths are computed relative to the
  source tree. `data/` (it held the global search history and dossier files, removed on
  18 November 2026; nothing writes there now) and `download/` (the cache and the exported PDFs)
  are volumes.
- **Chromium runs as a normal user** with every capability dropped and no `--shm-size`.
  Measured: about 280 MiB idle, about 1.06 GiB and 195 processes with four PDF exports at
  once; Docker's default 64 MB `/dev/shm` is enough (Playwright's Chromium avoids it).
- **No Redis.** MERL-T's job queues live in Redis as pickled objects, so a scraper able
  to write there could get code run by the worker. The cache is the filesystem.
- **Behind the ingress set `TRUSTED_PROXIES=1`.** At 0 every client shares the ingress's
  address, and one rate-limit bucket.
- **Behind the ingress the scraping routes need a login.** The Caddyfile asks the server
  (`GET /api/auth/verify`) before it passes a request on, except `/version` and `/health`.
  The Python API itself stays unauthenticated inside the network (the ingress is its only
  door) and never sees the login token (`header_up -Authorization`). The login check is
  timed out after ten seconds (a `504`), so a server that hangs fails the request instead
  of holding it.

## The desktop app's scrapers' process

## The desktop app's scrapers' process

`local_app.py` (spec `docs/superpowers/specs/2026-12-12-desktop-self-hosted-sources-design.md` §3): the same
application, started by the desktop app's shell with the bundled Python, beside the Node local server, which alone
calls it (`apps/server/src/local/sources.ts`). Its contract is the file's header. In short:

- **The launch secret** comes on the first stdin line (`secret=…`), never from a file, an argument or the
  environment; every request carries it as `X-Lexcraft-Secret`, and `SecretGuard` answers 401 with no body before any
  route runs to a request without it, with it twice, or with an `Origin`. The header is taken out before the app sees
  the request. **No CORS** (`NormaController(cors_origins=[])`).
- **A port the system chooses on 127.0.0.1**, told on stdout as `VISUALEX_READY port=<n>` once the lifespan has
  started; nothing else ever goes to stdout. One Hypercorn worker (`worker_serve` on our own socket, Hypercorn pinned).
- **Its data** under `--data-dir` (`VISUALEX_DATA_DIR`, read by `tools/config.py` as `DATA_PATH`: the caches, the
  indices, the reviews' store) and its working folder; **its log** in `<log-dir>/scrapers.log` at INFO, colour codes
  taken out, no access log. The Normattiva pages' ceiling is `--cache-max-mb` (1 GB by default, G-767).
- **The end of stdin is its end.** Tests: `tests/test_local_app.py`.

## The norms read, counted

## The norms read, counted

`data/letture.sqlite3`, design `docs/superpowers/specs/2026-12-15-norm-reading-counts-design.md`. With
`READING_COUNTS=on` (the deployment, from `infra/.env`, once the privacy notice is online; off by default, in
development and in the desktop app), every article
`/fetch_article_text` or `/stream_article_text` hands back with its text to a request that came through
the ingress (`X-Forwarded-For`; the server's watcher and MERL-T send none and are not counted; the
plancia's check sends `X-Lexcraft-Monitor` with the secret in `data/monitor-token` and is not counted either) adds one to
its norm's row of Rome's day, once per reader: an in-memory set of HMAC digests of address and norm under
a random daily salt, never on disk or in the log, dropped at midnight and on restart. A row is the norm (`tipo_atto`, `data`, `numero_atto`, `allegato`, `numero_articolo`, the URN
beside them), the day and the count of readers: never a reader, an address, a time or a searched word, and the version
asked for is left out. A count runs off the loop and never fails a reading (`services/readings/store.py`).

- **Read out by files only**, no route: `python -m visualex_api.services.readings top --day YYYY-MM-DD|yesterday
  [--limit N]` (JSON lines) and `month --month YYYY-MM` (CSV). Both hold only the rows read by at least
  `MIN_READINGS` (3) readers in their day; the floor is not an argument. `backup --to FILE` is the nightly copy's way in. Run them in the container (`docker compose
  exec scrapers …`). Tests: `tests/test_reading_counts.py`.
