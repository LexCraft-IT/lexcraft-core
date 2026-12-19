# The desktop app's local copy of the texts read (2c, M3)

Status: draft, for Guglielmo's decisions in §8. Builds on
`2026-11-26-desktop-local-mode-design.md` (M3: «the byte-exact text copy») and
`2026-12-03-desktop-sources-token-design.md` (the forwarder of G-659).

## 1. What and why

In the desktop app, every reading of a norm goes from the local server to LexCraft online (G-659). With the warm
connection (2b), a reading through Funnel costs 0.16–0.18 s once the connection is warm, and 0.5–0.9 s on a new
connection; Normattiva's own time comes on top for a text the online server has not cached. With no network, nothing
can be read. Guglielmo's goal for 2c: **the second reading of an article is immediate and works without network**.

2c keeps, in the app, a copy of each source answer the lawyer has read, and answers from it the next time.

Out of scope:
- reading ahead (texts never asked for);
- the decisions' PDFs, the export, the searches of decisions and rassegne (§3);
- any copy on the web: the web's own cache stays session-only (`articleFetchCache.ts`).

## 2. The rule it must keep (rule 23)

Highlights and notes are anchored on `article_text` by offset and text. A copy that differs by one character from
what the online server would answer moves or drops every anchor after it, silently. So:

- **The copy is the online answer's bytes, kept and given back unchanged.** The local server never parses, re-encodes
  or re-serialises what it keeps. It stores the decompressed body exactly as received, with its `content-type`, and
  answers with those bytes.
- **Only a whole, clean answer is kept:**
  - a 200;
  - a body that arrived to its end, never one cut by a timeout or a dropped connection;
  - for the NDJSON stream, no line with `error` and no `time_budget` line, because those answers are partial by
    design.
- **The test against the online answer (§7).**
  - The forwarder fills the copy from an upstream that serves the real texts the tests already carry: the 27 texts of
    `articleRender.test.ts` and the anchors of `conventions/contract/anchors.json`.
  - A second request is then answered from the copy.
  - The test compares the bytes, and also each `article_text` with the upstream's, character by character.
  - A script runs the same comparison against LexCraft online, with a real token, before each internal build. It is
    not run in CI, which has no account.

## 3. What is kept

| Route | Kept | Why |
| --- | --- | --- |
| `POST /stream_article_text` | yes | the search panel's reading (`SearchPanel.tsx`) |
| `POST /fetch_article_text` | yes | dossiers, Compare, the peek, citations (`articleFetchCache.ts`) |
| `POST /fetch_tree`, `/fetch_rubriche` | yes | the act's index, read with the articles |
| `POST /fetch_norma_data`, `/fetch_all_data`, `/fetch_brocardi_info` | to decide in the plan, after measuring which the reader calls on a second reading | |
| `/search_decisions`, `/search_eu_case_law`, `/search_rassegne`, `/parse_query*`, `/extract_citations`, `/fetch_norm_links`, `/fetch_alias_catalog`, `/health` | no | searches and helpers: their answer depends on the moment, and they are fast |
| `/fetch_decision`, `/fetch_decision_pdf`, `/export_pdf`, `/fetch_rassegne`, `/fetch_recitals` | no, for now | large or rarely read again; a later step if Guglielmo asks |
| the glosse (`/api/article-discussions…`) | never | community content, which changes and is not a source |

**The key** is the route plus the request body in a canonical form: JSON parsed, keys sorted, written without spaces.
Two searches that differ only in key order or spacing are the same reading. Nothing else of the request is part of
the key: neither the user nor the token. A body that is not JSON, or is larger than 16 KB, is not kept.

## 4. When the copy answers (freshness)

A text «in force today» (`version: "vigente"` with no `version_date`) can change on any day the Gazzetta publishes. A
text at a date (`version_date` set, or `version: "originale"`) cannot. The answer also carries validity notes that
are relative to the day of the request (`validity`, «modifiche in arrivo»).

Recommended policy (decision D1, §8):

- **A text at a date:** the copy answers for as long as it is kept. Its bytes are what LexCraft online answered for
  that date.
- **A text in force today, read within 24 hours:** the copy answers at once. Behind it, the local server asks LexCraft
  online again, and if the answer's bytes differ, it replaces the copy for the next reading. The open page is not
  changed under the lawyer: a text that moves while being annotated would be the worse failure.
- **A text in force today, read more than 24 hours ago:** LexCraft online first.
  - When the network answers, its answer is shown and kept.
  - When the network is down, the copy answers, marked: the response carries `X-LexCraft-Copy: <date of the copy>`.
    The web shows a neutral line above the text: «Copia salvata il 3/12/2026: senza rete non è stato possibile
    controllare aggiornamenti.»
  - That needs a small lexcraft-web PR (§6).
- **No network and no copy:** as today, 503 `network_needed`.

Without the marked fallback, an offline reading would show a text of unknown age as current, and a lawyer could rely
on it. The 24 hours match Normattiva's daily publication. Guglielmo may choose another window (D1).

## 5. Where it is kept

The source texts are public, but which ones a lawyer read, and when, is not. So the copy is encrypted like the rest
of the app's data.

- **A file of its own:** `sources-copy.db` in the data folder. It is SQLite with SQLite3MultipleCiphers (ChaCha20), the
  same driver and settings as the database (`local/database.ts`, `configure`).
  - It is not a table of the main database. The copy is not the lawyer's work: it is left out of backups (M4), it can
    be emptied without a migration, and it never touches the Prisma schema that the online server shares.
  - It is not a migration either, so nothing is reserved in the owners' register.
- **Its key** is derived at start-up from the database key, before `takeLocalKey` forgets it:
  - HKDF-SHA-256 with `info = "lexcraft sources-copy v1"`;
  - one key per purpose, and the database key itself never reaches a second file;
  - the shell does not change.
- **The schema:** one table.

  | Column | Content |
  | --- | --- |
  | `key` | SHA-256 of route plus canonical body |
  | `route` | |
  | `body` | BLOB, the bytes |
  | `content_type` | |
  | `dated` | 0 or 1 |
  | `fetched_at` | |
  | `read_at` | |
  | `size` | |

- **Size:** at most 200 MB (decision D3). Past that, the entries read longest ago are deleted first. An article is a
  few KB, so 200 MB holds tens of thousands of readings.
- **A corrupt or unreadable file** is deleted and started again empty. It is only a copy, and the app never fails to
  start because of it.
- **Emptied:**
  - with «Svuota la copia dei testi letti» in the app's Settings menu (D4);
  - with «Ripartire da zero» (the data folder).

  Signing out of LexCraft online does not empty it: the texts are the same for any account (D4).

## 6. What changes, by repository

- **lexcraft-core**, in `src/local/`:
  - `sourcesCopy.ts`: the file, its key, read, write, eviction, emptying;
  - the forwarder in `sources.ts`: the cacheable routes; the copy consulted before the upstream; the copy written
    after a clean answer; the background refresh; the marked offline answer;
  - the timing line, which gains the outcome `copy` (`source POST /fetch_article_text copy total_ms=3`). It still
    never names the query or the body;
  - a local route `POST /api/local/sources-copy/clear`, with the web's header, for the menu item.
- **lexcraft-web:**
  - the neutral line for `X-LexCraft-Copy` in the reader (search panel, `articleFetchCache`, Compare, the peek);
  - nothing else. On the web online the header never comes.
- **lexcraft-app:**
  - the menu item «Svuota la copia dei testi letti…», with a confirmation, which calls the local route;
  - the pin of the core and web releases that carry 2c.

## 7. Tests

- **Rule 23 (core, CI).** The forwarder sits in front of a stand-in upstream on 127.0.0.1 that serves the 27 real
  texts and the anchors' texts.
  - First reading: from the upstream. Second reading: from the copy.
  - The bytes are identical, and so is each `article_text`.
  - The same runs for a stream of several articles and for `fetch_article_text`.
  - A test proves that an answer with an `error` line, a `time_budget` line, a cut body or a non-200 is never kept.
- **Freshness:**
  - a dated text is answered from the copy with the upstream down;
  - a current text within 24 h answers from the copy and is refreshed behind it;
  - after 24 h it goes upstream, and with the upstream down it answers the copy with `X-LexCraft-Copy`;
  - a refresh with different bytes replaces the copy for the next reading only.
- **The file:**
  - it is encrypted: no text of an article appears in the file's bytes;
  - a wrong key is refused;
  - a corrupt file is replaced empty and the server starts;
  - eviction holds the cap;
  - emptying works, and needs the web's header.
- **Privacy:** the timing line never holds a body or a query on a copy hit either.
- **Against LexCraft online (script, before each internal build).**
  - It reads 10 known articles twice through a local server with a real token: in force, at a date, a range, an
    annex.
  - It compares the second answer (from the copy) with a third read straight from LexCraft online, byte for byte.

## 8. Decisions for Guglielmo

- **D1, freshness of texts in force today:**
  - (a) the copy answers for 24 h and is refreshed behind; after that, online first, with the marked copy only without
    network. *Recommended.*
  - (b) always online first, the copy only without network: no speed gain when online.
  - (c) the copy always first, refreshed behind: fastest, but a text changed today is shown old once.
- **D2, the offline line's wording:** «Copia salvata il <data>: senza rete non è stato possibile controllare
  aggiornamenti.» Luca's area for the look.
- **D3, the cap:** 200 MB, oldest-read deleted first.
- **D4, emptying:**
  - a Settings item with a confirmation;
  - the copy kept on signing out of LexCraft online.

## 9. Order of work

1. This spec, then a plan in `docs/superpowers/plans/`.
2. Core: `sourcesCopy.ts` and the forwarder, with the rule-23 tests. An attack review covering:
   - a poisoned copy (§2: only from the fixed origin, over TLS);
   - a key mix-up between routes;
   - a body that grows the file without bound.
3. Web: the `X-LexCraft-Copy` line (review requested from LP-legal, not awaited).
4. App: the menu item and the pins, then an internal .dmg with the script of §7 run against LexCraft online.
