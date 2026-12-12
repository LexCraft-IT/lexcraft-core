# The Massimario's volumes, read as books — Design

**Date:** 2026-12-12
**Status:** asked by the owner on 12 December 2026 («aggiungiamo i volumi del massimario»). Short by
design, written with the code: the core's routes in one pull request, a working base of the view in
lexcraft-web in another, for the other owner to redraw. The choices that were not the session's to
make are listed in §6: each is the cheapest one to undo.
**Builds on:** `2026-10-30-rassegne-without-merlt-design.md` (the API's own store) and
`2026-11-01-rassegne-search-page-design.md` (the page «Rassegne»). Today a reader reaches a passage
of the reviews from an article (the panel) or from words (the page); a volume cannot be opened and
read from its first page.

**Not in it:** anchors, notes or highlights on a passage (still undecided, G-399's Q3); a search
inside one volume (the page's search already reads where a passage sits); the portal (a standing
rule: everything comes from the local store, no request leaves); MERL-T; the MCP server.

## 1. What a reader gets

1. **The volumes**: every volume the store holds, by year, civil and penal, with its title.
2. **A volume's index**: its parts, their chapters with the authors, each chapter's paragraphs (the
   «§» the provenance line already names), and how many passages each holds.
3. **A chapter, whole**: its paragraphs one after the other, each passage with the articles and the
   decisions it cites, the chapter before and the one after.
4. **A passage in its place**: from a result of the page «Rassegne» or from the article's panel,
   «Apri nel volume» opens the chapter at that passage.

## 2. The core: three routes over the store

`POST /fetch_rassegne_volumi`, `POST /fetch_rassegne_indice`, `POST /fetch_rassegne_capitolo`, on the
Python API beside `/fetch_rassegne` and `/search_rassegne`, reading the same file. No new schema, so
no rebuild and no release step: where a passage sits is already in its record.

- **Not the internal route.** `GET /massimario/volume/<id>/records` stays what it is, MERL-T's and
  outside the ingress. The three routes give what a reader needs and nothing of the ingestion: no
  parse report, no build date, no `pieces`, no norm spans, no `materie`.
- **Behind the login** (ADR-001). The three names sit under `/fetch_rassegne`, which the contract's
  `legal-paths.json`, the ingress's `@legal` and Vite's proxy already route by prefix, as
  `/parse_query_batch` sits under `/parse_query`: the same login check, the same quota (price 1: a
  local file, nothing asked outside). `infra/ingress/paths.test.mjs` holds it. The desktop's local
  mode matches whole segments, so `apps/server/src/local/sources.ts` names each, with its fields.
- **POST only, a JSON object.** No words travel here, but what a person reads should not sit in an
  address either (G-678): a GET is 405. `q` and `urn` are refused with a 400, so a caller that meant
  one of the other two routes is told. Nothing of what is read is logged.
- **The same refusals:** 400 `richiesta_non_valida` with `errori` (a body that is not an object, a
  field that is not a whole number of up to nine digits); 503 `rassegne_non_disponibili` (a store
  that cannot be read, or of an unknown schema); 404 for a volume or a section the store does not
  hold. No store: the list is empty (200), the other two are 404.

| Route | Body | Answer |
| --- | --- | --- |
| `/fetch_rassegne_volumi` | `{}` | `{volumi: [{id, anno, archivio, numero, titolo, passi}]}`: newest review first, a year's civil volumes before its penal ones, then by number |
| `/fetch_rassegne_indice` | `{volume}` | `{volume, parti: [{nome, titolo, capitoli: [{id, nome, titolo, autori, passi, sezioni: [{id, numero, titolo, passi}]}]}]}`, in reading order |
| `/fetch_rassegne_capitolo` | `{volume, sezione}` | `{volume, archivio, parte, capitolo, sezioni: [{id, numero, titolo, url, items: [{id, testo, articoli, pronunce}]}], passi, precedente, successivo, fonte}` |

- **What is read in one go** is a chapter: the run of sections that name it. A section outside any
  chapter (56 of them in four volumes: a part's «Premessa», and one 2012 volume built of loose
  sections) is read alone, and comes in the index as an entry with no chapter (`id: null`). What sits
  outside any part comes under a part with no name.
- **A chapter is asked by any of its sections**, because that is what a passage carries: an item of
  `/fetch_rassegne` or `/search_rassegne` has `volume.id` and `sezione.id`, and no chapter id. The
  index gives every chapter its sections, so the first one opens it. One address for a chapter, a
  loose section and a passage's place.
- **`precedente` and `successivo`** are the units before and after in the volume (`{sezione, tipo,
  nome, titolo}`, `tipo` saying a chapter from a section read alone), null at its ends, so reading
  on needs no index.
- **One text.** An item's `id` and `testo` are the passage's `id` and `testo` in the other two
  routes, from the same stored record: should a passage ever be marked, rule 23 of the root
  `CLAUDE.md` finds one text whichever route served it. A test compares them.
- **Titles are labels.** The portal writes its titles with HTML entities («L&apos;ordine pubblico»:
  1,091 of the 9,160 section titles); the passages' text has none. The store now serves titles and
  authors' names decoded, in these routes and in the other two alike: whole entities only, so a
  plain «&» in a title stays. A passage's text is never touched.

## 3. The web: a view «Volumi» of the page «Rassegne»

In lexcraft-web, a base built from the components the app already has.

- **Where:** the page «Rassegne» gets two views with their addresses, «Cerca» (`/rassegne`, as
  today) and «Volumi» (`/rassegne/volumi`), as a row of tab links under the title.
- **Addresses:** `/rassegne/volumi` (the volumes by year), `/rassegne/volumi/<volume>` (its index),
  `/rassegne/volumi/<volume>/<sezione>` (the chapter that holds that section, opened at it). The
  numbers of a public volume, never words; the passage chosen travels as the navigation's state, by
  its id, as the search page's does.
- **Reading a chapter:** where it sits (volume, part, chapter, authors), each «§» as a heading, each
  passage as plain text nodes with «Articoli citati» (opening the article as the search page does),
  the decisions it cites, «Aggiungi alla pratica», the credit to the Office with the link to the
  portal's section, and «precedente» / «successivo» at the foot.
- **«Apri nel volume»** on a result of the search and on a passage of the article's panel.
- **States:** loading; no store («Le rassegne non sono ancora caricate su questa installazione.»); a
  volume or a chapter that is not there, with the way back to the list; a 503 or no answer with
  «Riprova»; a 429 with the quota's line. What was read stays in memory for the session (the way back
  costs no request) and is forgotten at logout.

## 4. Rights

Unchanged from the 30 October design §7: the prose stays in the store, never in the repository;
every section credits the Office and links to its place on the portal; the routes are behind the
login and the quota. A chapter in one answer does not change what a signed-in person can read: the
same passages come by norm and by word today. Tests use the synthetic volume; the check on real
volumes runs only where a local archive is named.

## 5. Measured

On the 63 volumes (98,840 passages, 1,431 chapters and loose sections), built from the local
archive, on a development Mac, 12 December 2026:

- the list: 7 KB, 1.4 ms;
- an index: 53 KB at most, 2–4 ms (15–40 ms the first time a volume is read);
- a chapter: 55 passages and 49 KB at the median, 131 KB at the 90th percentile, 249 KB at the 99th,
  388 KB at most (356 passages); 3 ms at the median, 11 ms at most.

A volume's skeleton is read from the first passage of each of its sections, never from every
passage; the join's order is fixed in the statement, since SQLite's planner, left to itself, took
3.7 s on the largest volume.

## 6. Decided here, confirmed by the owner

Each is the cheapest choice to undo, and none changes stored data. The owner answered on 12 December
2026: items 1 to 4 confirmed (G-750, «Confermo»); item 5, no reading event (G-748, «No»); item 6, the
MCP tool, «Subito» (G-749), now §8.

1. **No entry of their own in the contract.** The three routes ride the `/fetch_rassegne` prefix.
   Giving each its own line (as `/fetch_decision_pdf` has beside `/fetch_decision`) is a minor of
   lexcraft-contracts and one line of the Caddyfile, whenever wanted.
2. **A chapter is not paged.** The largest is 388 KB before compression. `cursor` and `limit`, as
   the other two routes have them, can be added without breaking a caller.
3. **A loose section is read alone.** The 2012 penal volume has a run of 41 under one part; joined
   they would be 552 passages in one answer.
4. **Titles decoded in the two older routes too**, so the same place has one name everywhere. It
   changes what the panel and the search show for those titles (the apostrophe instead of
   «&apos;»), and the provenance line of a passage saved to a practice from now on.
5. **No reading event is recorded.** The scrapers do not know who asks (the ingress keeps the login
   from them), and the other two routes record none. A record of what a person reads in the reviews
   would be the server's, with its own table and consent: a decision for both owners, not a default.
6. **No tool in the MCP server** in the first pull request. The MCP server had no tool reading the
   reviews at all, by norm or by word (this line said otherwise before; it was wrong). Answered
   «Subito»: §8.

## 7. Verification

- API: the three readings and their routes on the synthetic volume (order, a chapter by any of its
  sections, a loose section, the ends of a volume, one text across routes, titles decoded and text
  untouched, nothing of the ingestion in an answer, no store, 404, 503, validation, POST only,
  nothing read in the logs); on every real volume, where an archive is named, that the index's
  chapters read one after the other give each passage once, in reading order.
- Ingress: the three names are routed by `/fetch_rassegne*` alone and are not open.
- Local mode: each route forwarded by its own name with its own fields.
- Web: the three views' states, the way from a passage to its place, the keyboard and a phone width;
  vitest, build, lint; a browser pass against a store built from the local archive.

## 8. The MCP tool (G-749)

The MCP server never reaches the Python API (D-037): it calls the server, with a token exchanged for
each call. So the server gets three routes that pass the Python API's readings on, and the MCP server
one tool over them.

- **Server:** `POST /api/rassegne/volumi` `{}`, `/api/rassegne/indice` `{volume}`,
  `/api/rassegne/capitolo` `{volume, sezione}` (`apps/server/src/routes/rassegneVolumi.ts`), behind
  the login, a JSON object holding only those numbers (anything else is a 400 and never goes up), the
  Python API's answer as it gives it, its 404 with its own reason, 503 when the store or the API cannot
  answer. In the delegated table under `dossier:read`, one point a call: every connection holds that
  scope, so no consent changes; a scope of their own is a later choice. Adding them is a security
  decision (the table's rule): what they give is the passages any signed-in user reads in the web, and
  nothing of the user's.
- **MCP:** `omnilex_leggi_volumi_massimario` (lexcraft-mcp): no argument, the volumes; `volume`, its
  index; `volume` and `sezione`, the chapter that holds that section, a page of passages at a time
  (`pagina`), so that a chapter of 356 passages does not fill a client's context at once. The text of a
  passage is given as the store holds it.
- **No reading event** (G-748), here as in the web.
