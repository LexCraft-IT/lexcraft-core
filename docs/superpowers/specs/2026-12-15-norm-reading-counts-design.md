# Counting the norms read (T162, T195)

15 December 2026. Asked by the owner through the orchestrating session: the norms read one day go into
the next night's prepared cache, and over time the most read norms show, seasons included. The counts
the desktop app may send (design 2026-12-12-desktop-self-hosted-sources §8) bind this design too.

## 1. What is counted

One row per norm and day, with the number of readers. Nothing else: no account, no address, no
session, no time of day, no searched word, nothing that ties two readings to one reader.

- **A reading** is an article handed back with its text by `/fetch_article_text` or
  `/stream_article_text` (each article of a stream is one). An error, an empty text or a time-budget
  line is not counted. Readers without an account (G-774) are counted as the others.
- **Only a reader's request**: one that came through the ingress, which adds `X-Forwarded-For` to
  every request it passes on. The server (the saved norms' watcher, every 6 hours) and MERL-T call the
  scrapers directly and send none: their readings are machines', and the watcher would read one
  person's saved norm four times a day, over the floor of §3 on its own.
- **Not the plancia's own check.** Uptime Kuma reads an article through the public ingress every few
  minutes, from the VPS's address, which other visitors may share: it is told apart by a secret, never
  by its address. It sends `X-Lexcraft-Monitor: <secret>`; the scrapers compare it (in constant time)
  with the file `monitor-token` beside the store (`READING_COUNTS_MONITOR_TOKEN_FILE` names another),
  read again when it changes. With no file, or one under 24 characters, the header means nothing. The
  secret is never logged; on the deployment host it lives in that file (mode 600, owner app) and in
  the monitor's settings.
- **The norm** is the article's request identity, as `norma_data` gives it: the act's type as
  written (`tipo_atto`), date, number, annex and article. The URN goes beside it, without its version
  (`!vig=…`, `@originale`). The version asked for (`versione`, `data_versione`) is left out: a reading
  of the text of 2019 is a reading of the same article.
- **The day** is Rome's.
- **One reader counts once per norm and day** (the owners, 15 December 2026, through the
  orchestrating session). Who has already read a norm today is told by a set kept **in memory only**:
  a keyed digest (HMAC-SHA-256, 16 bytes) of the reader's address and the norm, under a salt drawn at
  random for the day. The salt and the set are never written to disk or to the log; both go at Rome's
  midnight and when the process restarts (so after a restart a reader may count once more that day).
  The address is the one the rate limit already reads (`client_address`, behind the one trusted
  proxy). Past 500,000 digests in a day a reading is not counted rather than the set growing. Readers
  behind one address (an office) count as one.

## 2. Where: the scrapers, in a SQLite file of their own

The ingress asks the server only whether a request may pass, with its path and not its body, so the
server never sees which norm is read; the scrapers do. They keep the counts in
`data/letture.sqlite3` (`READING_COUNTS_STORE` names another file), in the data volume beside the
reviews' store. Chosen over a Prisma table fed by an internal route (no shared secret, no migration);
if the owner prefers the table, the store's rows move there unchanged.

- **Off unless `READING_COUNTS=on`.** The deployment turns it on with `READING_COUNTS=on` in `infra/.env`, read by
  `infra/compose.scrapers.yml` (off when unset), once the web's privacy notice is online. The
  development stack and the desktop app's local scrapers count nothing: the app's counts are the
  lawyer's choice and will reach the online server when it receives them (§8 there).
- A count never fails or slows a reading: it is written off the event loop, and a failure is logged
  by its class and place only (`failure(exc)`), never the norm (`services/visualex/CLAUDE.md`, «What
  the log holds»).
- Kept for ever, so that seasons show. The nightly copy on the deployment host (outside this
  repository, T195) takes it through `python -m visualex_api.services.readings backup --to FILE`,
  SQLite's own backup, never the open file's bytes.

## 3. Reading the counts out: files, no route

No HTTP route: nothing new to attack. A command run on the host writes two files, both holding
**only the rows read by at least 3 readers that day** (three addresses, §1): a norm one or two people
read does not show. A person who changes address within the day (home, office, mobile) can still count
twice; the floor narrows what a row says, it does not make it anonymous. The files stay with the
owners:

```
python -m visualex_api.services.readings top --day YYYY-MM-DD --limit 200   # JSON lines, most read first
python -m visualex_api.services.readings month --month YYYY-MM              # CSV: day, norm, readings
python -m visualex_api.services.readings backup --to FILE                   # the whole store, for the copy
```

In the container: `docker compose exec scrapers …`, since a read-only connection still needs the
folder writable when the store is in WAL mode.

The floor of 3 is fixed in the code, not an argument. On the deployment host a cron of the service
user runs `top` for yesterday every night at 01:30 and `month` on the 1st into an outgoing folder;
the machine that prepares the cache reads it with a read-only key (T195). The monthly CSV is how the
owners look at the data for now.

## 4. Tests

The store (counting, Rome's day, the floor, the export forms, the backup, the URN without its
version), the two routes counting what they hand back to a reader and nothing from inside the stack,
the switch, a broken store not failing a reading, and the log guard.
