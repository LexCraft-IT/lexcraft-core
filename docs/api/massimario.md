# The Massimario's reviews: portal, store, routes (`services/visualex`)

## The portal

- `massimario_portal.py` — one element of the Massimario portal (MERL-T's internal
  `/fetch_massimario`, and the store's build with `--portal`), behind a firewall, so paced
  (≥ 1.5 s, the environment can only slow it down), the client's own retries off, a 403 or
  429 is a stop (`429` to the caller).

## The package

- `massimario/` — the Massimario's annual reviews in the core (design
  docs/superpowers/specs/2026-10-30-rassegne-without-merlt-design.md, option (a), G-394): the
  parsing moved from MERL-T (`paragraphs`, `citations`, `urns`, `rv_bands` + `rv_bands.json`,
  `identity`, the reading half of `volume`), the paragraph records with the volume's parse report
  (`records`, `PARSER_VERSION`), the store (`store`), its build command (`build`), the `Rv.` table's
  builder (`rv_bands_build`) and the routes (`routes`: by norm, by words, and the volumes read as
  books). It never imports MERL-T; MERL-T may read
  the records. `identity.py` is a copy of MERL-T's graph key, pinned to the golden file's decision keys
  (`tests/test_massimario_identity.py`), without the labels: the web writes a decision's label from
  its fields. Until MERL-T's adapter reads records (PR 3 of the design), MERL-T keeps its own copies of
  the parsing modules: a fix to the grammar lands in both, and is measured on the whole archive.

## `/fetch_rassegne`

- `POST /fetch_rassegne` with `{urn, anno?, archivio?, cursor?, limit?, q?}` in a JSON body (POST only,
  G-678: a norm read never sits in an address; a GET is 405) — the Massimario's review paragraphs
  citing a norm, from the store (`massimario/store.py`), for the article page: `urn` up to 500
  characters, put through `normalize_norm_urn`; `anno` 1900–2100; `archivio` civile | penale; `cursor`
  up to six digits; `limit` 1–50 (10). 200 `{urn, total, anni: [{anno, passi}], archivi, anno, items,
  next_cursor}` (newest year first; the page of `anno` when it has paragraphs, else of the newest), each
  item the panel's `RassegnePasso` (decisions without `label`); 200 with `total: 0` when no store is
  built; 400 `richiesta_non_valida` with `errori`; 503 `rassegne_non_disponibili` for a store that
  cannot be read or of an unknown schema. A local file only: no request leaves, no MERL-T hop. `q`
  (G-399, POST only: a GET with `q` is a 400, since an address ends up in access logs; never logged
  here either) keeps the paragraphs holding every word, each read as the start of a word, accents and
  case folded, in the text or where it sits (volume, part, chapter, section, authors): at most 200
  characters and 8 words of two letters or digits or more (`store.terms`; never the user's text as FTS
  syntax), a blank `q` is no search; the counts, `archivi` and the pages all follow it. A body that is
  not an object, or a field that is not a string or a whole number, is a 400. In the Vite proxy and the
  ingress's `@legal` list, behind the login (ADR-001); the web calls it with POST through `legalFetch`

## `/search_rassegne`

- `POST /search_rassegne` — `{q, archivio?, anno_dal?, anno_al?, ordine?, cursor?, limit?}` in a JSON body: the paragraphs of every
  volume holding each word of `q` (`store.search`), for the page «Rassegne» (spec
  `2026-11-01-rassegne-search-page`, G-404). `q` required, with `/fetch_rassegne`'s limits and reading;
  `archivio` civile | penale; `cursor` up to six digits; `limit` 1–50 (20); `urn` and `anno` are refused
  (that is the panel's route). `anno_dal`, `anno_al` (1900–2100, the first not after the second) keep the
  reviews of those years; `ordine` `desc` (the default) or `asc` (T175, the topic search's one year filter).
  Newest review first (year, then volume), or oldest first, then the volume's reading order.
  200 `{total, volumi, archivi: [{archivio, passi}], anni: [{anno, passi}], items, next_cursor}`: `total` under
  the archive and the years chosen, `archivi` in those years whatever archive is chosen, `anni` per year in
  the archive chosen whatever the years (the filter's chips), `volumi` the store's (0: no store built); each item the panel's
  `RassegnePasso` with no highlight, plus `articoli` (`{urn, citazione}`, each article once, in the order
  the text first cites it; an act without an article left out). 400 `richiesta_non_valida`, 503
  `rassegne_non_disponibili` as above. POST only (a GET is 405: no address keeps the words), never
  logged. In the Vite proxy and the ingress's `@legal` list, behind the login, at the quota's default
  price (a local file, nothing asked outside)

## The volumes read as books: routes

- `POST /fetch_rassegne_volumi`, `POST /fetch_rassegne_indice`, `POST /fetch_rassegne_capitolo` — the
  volumes read as books, for the view «Volumi» of the page «Rassegne» (spec
  `2026-12-12-massimario-volumes`). A JSON object each, POST only (a GET is 405: what is read never sits
  in an address), nothing of it logged; `q` and `urn` are refused (400): nothing is searched here. Routed
  by the ingress's `/fetch_rassegne*` and Vite's `/fetch_rassegne` prefix, behind the login, at the
  quota's default price, like `/parse_query_batch` under `/parse_query*`; the desktop's local mode
  names each (`apps/server/src/local/sources.ts`). What a reader needs and no more: no parse report, no
  build date, no `pieces`, no norm spans.
  - `/fetch_rassegne_volumi` `{}` → 200 `{volumi: [{id, anno, archivio, numero, titolo, passi}]}`
    (`store.catalogue`): newest review first, a year's civil volumes before its penal ones, then by number;
    `archivio` civile | penale | misto; `volumi: []` when no store is built.
  - `/fetch_rassegne_indice` `{volume}` (a whole number of up to nine digits, or its digits as text) →
    200 `{volume: {…, passi}, parti: [{nome, titolo, capitoli: [{id, nome, titolo, autori, passi,
    sezioni: [{id, numero, titolo, passi}]}]}]}` (`store.volume_index`), in reading order. A section
    outside any chapter is an entry with `id: null` and no name, holding that section alone; what sits
    outside any part is under a part with `nome` and `titolo` null. Sub-sections come flat, after their
    section (`numero` «1.1»). 404 `volume_non_presente` (also with no store).
  - `/fetch_rassegne_capitolo` `{volume, sezione}` → 200 the chapter that holds the section, whole
    (`store.chapter`): `{volume, archivio, parte, capitolo: {id, nome, titolo, autori} | null, sezioni:
    [{id, numero, titolo, url, items: [{id, testo, articoli, pronunce}]}], passi, precedente,
    successivo, fonte}`. A chapter is addressed by any of its sections, which is what a passage found
    by the other two routes carries (`volume.id`, `sezione.id`); an item's `id` is the passage's `id`
    there, and its `testo` the same text (`test_the_text_read_in_a_volume_is_the_text_the_other_readers_serve`).
    A section outside any chapter is read alone (`capitolo: null`). `precedente` and `successivo` are
    the units before and after in the volume, `{sezione, tipo, nome, titolo}` (`tipo` capitolo | sezione;
    a section's `nome` is its number) or null at its ends. Not paged:
    measured on the 63 volumes (12 December 2026; 1,431 units), a chapter is 55 passages and 49 KB of
    JSON at the median, 131 KB at the 90th percentile, 388 KB at most (356 passages). 404
    `capitolo_non_presente` for a volume or a section the store does not hold.
  - 400 `richiesta_non_valida` with `errori`, 503 `rassegne_non_disponibili` as the other two.
  - Titles (a volume's, a part's, a chapter's, a section's, the authors' names) are served with the
    portal's HTML entities decoded (`store._label`: 1,091 of the 9,160 section titles hold «&apos;» or
    «&quot;»), by these three routes and by `/fetch_rassegne` and `/search_rassegne` alike. Whole
    entities only, with their semicolon: a plain «&» in a title stays (`html.unescape` alone reads
    «&parte» as «¶rte»). A passage's `testo` is never touched.

## Internal routes

- `GET /massimario/volume/<id>/records` — internal (MERL-T's ingestion, PR 3 of the design; not
  routed by the ingress, not proxied by Vite): a volume's records in reading order and its parse
  report, `{volume, parser_version, built_at, source, report, records}`; 404 `volume_non_presente`,
  400, 503 as above. A record: `paragraph_key`, `ordine`, `anno`, `archivio`, `text`, `volume`,
  `parte`, `capitolo {id, nome, titolo, autori, materie}`, `sezione`, `url`, `fonte`, `norme` (URN as
  `normalize_norm_urn` writes it, `start`, `end`, `citazione`, `comma`, `articolo`), `decisioni` (`key`
  or null with `motivo_senza_identita`, the citation's fields, de-duplicated by key), `pieces` (the
  `[start, end]` of `split_for_vectors`, ≤ 2,000 characters)
- `GET /fetch_massimario?kind=index|capitolo|sezione&id=<n>` — internal (MERL-T): one element of the Massimario portal, raw; paced at ≥1.5 s; 429 when the portal's firewall refuses (a 403 or 429 from the portal, or its "Request Rejected" page); a 5xx or a timeout is retried a few times by the module, then 500.

## The store

## The Massimario's reviews store

`data/rassegne-v2.sqlite3` (the schema version is in the name; `data/` is the `scrapers_data`
volume in a container, ignored by git). Built by hand, never by `./start.sh`: an empty store means
no panel, and a deploy never waits on the portal.

- **Build** (from `services/visualex`; in a container, `docker compose exec scrapers …`):
  `python -m visualex_api.services.massimario.build --archive <dir> [--volume N …]` reads a local
  archive in the portal's JSON (no portal request; the whole corpus of 63 volumes takes about 45 s);
  `--portal --volume N` reads the portal through the paced client (a few dozen requests a volume);
  `--remove N`, `--list`. Year-only acts are completed through Normattiva and remembered in the
  store (`resolved_acts`), so a rebuild does not ask again; `--no-resolve` asks nothing. The other
  volumes are kept; the new file is put in place whole, or not at all; a store that cannot be read
  stops the build (delete it and build again).
- **Size** (31 October 2026): vol. 96 about 4 MB; the 63 volumes about 222 MB (40 MB gzipped)
  without the keyword index, which schema 2 adds: 295 MB on disk, about 70 MB gzipped. Reading is one
  indexed query: art. 2043 c.c. (218 paragraphs over 14 years) in under 1 ms, a few ms in the API.
- **The keyword index** (schema 2): `paragraphs_fts`, SQLite FTS5, contentless (no copy of the
  text), `prefix='2'`, `unicode61 remove_diacritics 2`; rebuilt whole at the end of every build from
  the paragraphs the new file holds (about 3 s for the corpus). Measured on the 63 volumes, a search
  within a norm's paragraphs: one or two words a few ms; a two-letter word ~20–40 ms; eight
  three-letter starts ~220 ms (the worst the limits allow).
  The search in every volume (`store.search`, `/search_rassegne`; 2 November 2026, the 63 volumes, on a
  development Mac under heavy load, load average ~35, medians): a rare word under 1 ms; «usucapione»,
  «danno ingiusto», «responsabilità medica» 2–6 ms; «danno» (7,250 passages) ~15 ms; «di» (96,386) ~80 ms;
  eight three-letter starts, the worst the limits allow, ~150 ms (single runs up to about 1 s while the
  machine was busiest). One statement reads the index once for the counts and the page (`MATERIALIZED`);
  a deep page (offset 2,000) costs the same. FTS5 and the JSON functions are in the
  production image's SQLite (`python:3.12-slim-bookworm`, 3.40.1) and in macOS's.
- **The volumes read as books** (`store.catalogue`, `volume_index`, `chapter`; 12 December 2026, the
  63 volumes, medians on a development Mac): nothing new is stored. A volume's skeleton is read from
  the first paragraph of each of its sections (`_SKELETON`: one JSON read a section, the join's order
  fixed with `CROSS JOIN` — left to itself SQLite's planner walks the volume once per section, 3.7 s
  on the largest volume instead of 4 ms); a chapter is then one range of the `(volume_id, ordine)`
  index. The list 1.4 ms (7 KB); an index 2–4 ms, 15–40 ms the first time a volume is read (53 KB at
  most); a chapter 3 ms, 11 ms at most. `tests/test_massimario_local.py` checks on every real volume
  that the index's chapters, read one after the other, give each paragraph once, in reading order.
- **Backups.** Not in `scripts/datakit`: the store is derived, and deleting it costs one rebuild.
- **Schema changes.** The API refuses a store whose schema version it does not know (503, never a
  guess at an older layout). A release that raises `SCHEMA_VERSION` adds a step to the release
  checklist: rebuild or copy the new store before the deploy. A change that alters a record of the
  same raw volume raises `PARSER_VERSION` (stored per volume; anchors, if ever decided, pin it).
- **Rights.** The prose is the Office's (design §7): never in the repository. Tests use the
  synthetic volume (`tests/massimario_fixture.py`); `tests/test_massimario_local.py` runs on a local
  archive when `MASSIMARIO_ARCHIVE` names it.
