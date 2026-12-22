# Python API — services/visualex

Loaded when Claude works in this folder; the root `CLAUDE.md` holds the repository-wide rules.

### Python API (`services/visualex`)

- **`app.py`** (this folder): the server, UI + API, served by `asgi.py`. The alternative
  `/api/*` server with Swagger (`visualex_api/app.py`) was removed on 18 November 2026: nothing
  ran it, it missed the in-force rules, and it kept a global search history with no login
  (item 15 of the security inventory).
- **`services/`** — `normattiva_scraper.py`, `eurlex_scraper.py`, `eurlex_fetch.py` (where an
  EU act's page comes from: CELLAR first, by CELEX through the shared client — `source="cellar"`,
  the 303 followed by hand over https and re-checked against the allow-list — and EUR-Lex's site
  through Playwright second (where Playwright is not installed, CELLAR's answer stands), since eur-lex.europa.eu answers a server with an AWS WAF challenge,
  202 plus `x-amzn-waf-action` (`is_waf_challenge`); a page with no act's marker, `is_act_page`, is
  neither served nor kept; the URL the app holds and the copies' key stay EUR-Lex's; at most
  `BROWSER_SLOTS` (2) browsers at once per process; a call that finds none free within
  `BROWSER_WAIT_SECONDS` (20) raises a `NetworkError` (`status_code` 503) whose words say to retry:
  the reader sees them as the article's error, `/fetch_tree` as a 500; `tests/test_eurlex_browser_slots.py`),
  `brocardi_scraper.py` (switched off, below), `pdfextractor.py` (Playwright pool),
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
  answer (429/503) that states a `Retry-After` pauses its `source` for that wait, so the
  next request to the same source, from any caller, waits it out first, or is refused at
  once (429) when more than `MAX_PAUSE_WAIT` (30 s) is left; our own backoff never pauses
  the source; the pause lives in the client instance. Identical GETs sent while one is in
  flight share it (`tools/single_flight.py`): one request reaches the source, every caller
  gets its answer or its error, and nothing outlives the run; a request on the caller's own
  session or with a body always goes alone. `NormattivaScraper.get_document` and `get_tree`
  join their concurrent misses the same way, beneath their memory caches, so fifty readers
  of one cold article cost one page and one parse (measured: 79 requests to Normattiva → 2,
  T133); a tree's followers get a deep copy).
  - `brocardi_scraper.py` is **switched off**: Brocardi is no longer a source
    (D-078). No route calls it, no answer carries `brocardi_info` or
    `brocardi_error` (a client's `show_brocardi_info` is ignored),
    `/fetch_brocardi_info` answers 410, and its hosts are out of
    `ALLOWED_HOSTS`, so `ThrottledHttpClient` refuses them. The scraper, its
    tables in `map.py`, its tests and fixtures stay until they are deleted.
  - `normattiva_fragments.py` — an article read from Normattiva's fragment once its act is open
    (owner, G-652; T133). For the text in force, the first article of an act is read from its
    whole page, as before, in the act's own session (`NormattivaScraper.read_act_page`; Normattiva
    keeps the act in the session, so each act has its own cookies; `ActSessions`, 32 acts, 15
    minutes idle and 15 at most from the opening, so the index the addresses come from is never
    older; a live session is never replaced; closed at shutdown; readers of one whole page at
    once share one read); the following ones from the fragment
    (`/atto/caricaArticolo?…`, 4-33 KB instead of up to 2.6 MB) at the address the index gives the
    current version (`fragment_link`: one candidate only, never an article split into parts),
    checked to be the article (its validity reads the label, the extractor finds a text). The
    extractor's text on the fragment equals the whole page's on all 29 Normattiva articles of the
    harness, and so do the update notes. The fragment is stored under the article's URN and its
    extras beside it (`<URN>#frammento`: the index it came from, `act_updated` read from that
    index, which `read_validity` puts back, and the parts read from it, which `_page_extras_for`
    uses). The current version's address is the latest version's, a later one included (art. 3
    d.P.R. 131/1986, repealed from 2027: the same window as the whole page), so the «not in force
    yet» logic reads the same. Any doubt reads the whole page; after 5 fragments refused or not
    the article in a row none is asked for 10 minutes; a dated request never takes this path. A
    following article of a code: 4.2 → 0.6 s
  - `akn_parser.py` / `akn_fetch.py` — Normattiva's Akoma Ntoso export.
    **Structure and fallback only, never the display text**: the export
    transliterates every accent ("attivita'", "e'"), and `article_text` is the
    offset space every stored highlight and note is anchored to. Used to answer
    "does this article exist" when the HTML tree is unusable
    (`fetch_act_index`), and as a last-resort article text when HTML extraction
    fails outright (`fetch_act_article`, from `NormattivaScraper.get_document`).
    That text is an `AknArticleText` (a `str`, the export's characters untouched)
    and every article answer says where its text comes from, `text_source`
    "html" or "akn" (`text_source_of`, scan A.7); `get_document`'s 24-hour memory
    skips it (`skip_cache_func`), so the next request extracts again (from the
    page in the persistent cache while it lasts). Downstream, an "akn" text is
    never compared or stored by the saved-norm checks (the watcher by the field,
    the web's check by the field or the export's «### » heading), never anchored
    to by the assistant, never ingested by MERL-T or archived by
    `tools/archivio-normativo`. The web reader does not read the field yet.
    Only the article INDEX is cached — in memory, capped at
    `AKN_CACHE_MAX_ACTS`, and through the shared cache manager, with an
    in-flight registry so N concurrent cold requests download the act once.
    Article texts are never cached. `ParsedPart.dates` carries each article's
    FRBRWork date (component acts only), and `AktIndex.fingerprints` a sha256
    per article — both are metadata about the text, not the text. The hash
    is of the RENDERED AKN text (the markdown `akn_parser` produces,
    AGGIORNAMENTO blocks included), so a renderer change moves every hash — a
    harmless full refetch. The top-level map covers the dominant part only;
    an annex such as the preleggi or the disposizioni di attuazione must be
    read from `parts_fingerprints` (served as `parts` by
    `/fetch_act_fingerprints`), which is kept apart from `parts_detail` so
    the hashes do not ride along on every `/fetch_rubriche` answer. With
    the fingerprints a codice's in-memory index is a few hundred KB.
    `AktIndex.commi` / `parts_commi` keep, per article, the folded opening (48 letters and
    digits) of each comma of the export's rendering (`comma_starts.comma_openings`): a code's
    export separates two commi by an empty line and the items of a list by one line break,
    where the served HTML text separates both by an empty line (art. 163 c.p.c.). Openings
    only, never texts. `AktIndex.format` numbers what an index holds (`INDEX_FORMAT`, 1 since
    the openings): an index stored with a lower one counts as absent and is fetched again, so the
    day of an upgrade does not serve the index stored that morning without them.
    `AKN_ENABLED=false` disables the whole path and is read at call time.
    `normalize_article_key` in `akn_parser.py` is the pure canonicaliser for
    article numbers and needs no network; `comparable_article_key` is the same with an
    ordinal split in two words joined («135 sex decies», as the tree and the codice del
    consumo's export write it, is «135-sexdecies»), for comparing two spellings only —
    the keys `/fetch_rubriche` and the fingerprints answer keep the split. A component
    act's rubrica is read in brackets, or, in a part that writes them in brackets,
    without them when an amendment rewrote it so (`_unbracketed_rubrica`; the codice
    civile: 2840 of 3249 before, 3039 since 21 October 2026, the rest repealed, notices, or
    articles with no rubrica).
  - `normattiva_validity.py` — what a Normattiva article page says about its own
    validity: the window ("Testo in vigore dal … al …"), the version number, the
    act's last update, and a state (`current`, `historical`, `not_yet`,
    `abrogated`; `historical` means the window ended before today in Rome, a
    window ending today or later is `current` with its `valid_to` kept). Read
    from the raw page the scraper already keeps in its persistent cache (the key
    is the URN `get_document` returns), so it costs no request and never
    touches `article_text` (gotcha 23). A repealed article keeps its update notes
    and their markers on the page and they are not its text (art. 183-bis c.p.c.),
    so `abrogated` does not require an empty body; a whole-article or whole-act notice
    ("ARTICOLO ABROGATO", "PROVVEDIMENTO ABROGATO") is recognised by its words in any
    `ins-akn`, not by the `art_abrogato-akn` class (the class only matters to the structural
    fallback). Best effort: a page it cannot read yields no `validity` key at all, never a
    guess. It also holds the request guard `reject_future_version_date`, and
    `is_historical_request`, which guarded the Brocardi calls and has no caller since
    they stopped (D-078).
  - `citex/` — the citation spans of the public texts this service serves, read by citex, a model in a
    container of its own (`citex-service/1`). Off by default (`CITEX_ENABLED`): then no answer changes.
    On, the surfaces in `CITEX_SURFACES` (spec `docs/superpowers/specs/2026-12-17-citex-everywhere-design.md`):
    `note`, an article answer whose text holds «AGGIORNAMENTO (N)» notes carries `article_text_sha256` (a note
    outside the text, `testo_sha256`); `article`, every Normattiva article (never an EU one) carries the
    fingerprint of its whole text; `decision`, a decision found carries `testo_sha256`, one fingerprint per block
    of `testo`. `article_text_surface` says which, and a request whose surface is not the one the text was
    registered with is `disabled`. `POST /extract_citations_spans` gives the spans of a fingerprint: never of a
    text sent in (G-623). `service.py` reads a text once, when it is first asked for, in windows of
    `CITEX_MAX_CHARS` that overlap by up to `WINDOW_OVERLAP` and are cut at a line's end, one window at a time
    (so a note waits at most a window behind a long decision), up to `CITEX_MAX_TEXT_CHARS`; it keeps citex's
    raw answer in the `citex` cache per engine, mode and region (`|deduced|` when `CITEX_DEDUCED`, on by
    default); every failure is an item `status` the web answers with its own parser. citex's own deduced
    references are links only when its model agrees or the rule is `same_article` or `ivi`; otherwise
    `unresolved`, `not_certain`. A decision block's projection strips its ASCII edges, as the decisions'
    reader does (`Offsets(strip_edges=True)`). `spans.py` converts code
    points to UTF-16 and the rule-23 projection, reads each norm again with `identifies_act` and the
    codes table (not identified: no link), and holds the core's two rules. **The amending act**: the
    article of «La L. … ha disposto (con l'art. N)» goes to that act (`resolved`, `source: context`) when it
    is the sentence's subject (`_amending_acts`). **The act being read** (`context_act`): a bare article goes
    to it, never the article of the formula, one inside quotation marks, one whose own words name an act
    («33 del suddetto D.Lgs.», «del/della …» after it), or the agent of a change. Where it cannot tell, it leaves the reference
    to the reader. The shape is `conventions/contract/citations.json`; `tests/test_citex_spans.py`
    never runs the model. On Normattiva's notes there is one small
    comparison with the web's parser (30 notes, one reader's key, #863), not a blind measure: say so beside its figures.
    **`community`** (spec §5), the glosses and discussion messages: not served by this service but sent by the web's
    server when it saves one, `POST /citations_register {text}` (a string of 1 to `CITEX_MAX_TEXT_CHARS`, else 400) →
    `{sha256}`, `{sha256, status: "disabled"}` with nothing registered while the switch or the surface is off; the
    reading starts in the background at once, through the same queue and lock. `POST /citations_forget {sha256}` →
    `{forgotten}` deletes the entry and the text in memory, whatever the switch. Internal: the ingress's list and Vite's
    proxy do not hold them (`test_citex_spans.py` reads the Caddyfile). The reading is kept under
    `community|deduced|<sha256>` (`community|<sha256>` when `CITEX_DEDUCED` is off), **no engine id in the key**, as
    `{engine, spans, text}`: the public text beside its spans, so a restart answers from the cache
    (`_recalled`, put back only when its sha256 is the key) and an entry read by another engine is read again. A
    user's text has its own slot in memory (`community|<sha256>`), apart from a served text with the same words. A text
    forgotten while it is being read is not stored. No act is being read (context forced to `{surface: "community"}`).
    The same words in two glosses share one entry: deleting one forgets it for both until the other is registered
    again (the one-off command, or an edit). **The nightly comparison**, `POST /citations_community_keep
    {sha256s, complete: true}` (internal, not routed by the ingress; `complete` must be true, a 400 otherwise, the list
    may be empty and holds at most 200,000): the server's complete list of the fingerprints of the glosses and messages
    that still exist and are public; every `community` entry whose fingerprint is not in it is deleted (either mode),
    dropped from memory and marked forgotten → `{kept, forgotten}`, counts only (501 where the cache cannot be listed,
    Redis). A file of the cache does not keep its key, so an entry is a user's text when its value holds a `text`
    whose key, in either mode, hashes to the file's name (exact, and true of the entries written before they carried
    `surface: "community"`; `PersistentCache.entries` reads the namespace one entry at a time, in a thread). What is
    younger than `KEEP_GRACE` (an hour), and a text registered within it, is kept: the list is a moment older than they
    are. Entries of the other surfaces are never touched. With it a forget that was lost lasts a day at most.
  - `normattiva_notes.py` — the update notes («AGGIORNAMENTO (N)», `div.art_aggiornamento-akn`) of a
    Normattiva article page (G-386), read like `normattiva_validity` from the page the scraper keeps in its
    persistent cache: no request, `article_text` never touched (gotcha 23). The comma formats' extractor leaves
    them out (art. 3 d.lgs. 23/2015 lost its note on C. cost. 194/2018); the codes' format and the fallback append
    them to the text, so there they ride in both places with `note_nel_testo: true`. A note is `{numero, testo,
    ordine, corte_costituzionale}`, the shape mcp-legal-it 3.0.x writes: `numero` as written («129a»), `testo` with
    whitespace collapsed and links as their text, `corte_costituzionale` a word match («Corte costituzionale» or
    «C. cost.», and «sentenza»), never a legal reading. A block with no heading or number, or a «((n))» marker
    with no note n on a page that has notes, sets `note_non_lette` (a plain «(n)» does not: the text has those for
    other reasons; the portal also brackets amended words, «entro ((30)) giorni», so the notice can be a cautious
    one, never a lost note; «((2)).» opening a line is a renumbered comma, art. 117 TUB, and «((2027))» a year: neither
    counts, as in mcp-legal-it's reader), and so does an «AGGIORNAMENTO (n)» heading the reader did not take as a
    note (more headings on the page than notes read). A reader that raises gives `note_aggiornamento: null` and
    `note_non_lette: true`, never an error for the article. The page must be the article asked, as for `validity`. Normattiva's editorial `note-akn`
    notes are out of scope.
  - `normattiva_parts.py` — the parts of an article Normattiva splits (G-387): art. 1 l. 296/2006 is 14 entries
    of the page's tree, «1 (commi 1-100)» … «1 (commi 1301-1364)», linked with `art.progressivo=k`, and its URN
    serves the first only (comma 773 is in part 8). Read from the tree of the cached page, like the notes: no
    request, the text untouched; only the entries labelled «<article> (commi a-b)» count (the tree lists an
    article's earlier versions split the same way, «agg.149 (commi 1-100)»), the article compared by
    `comparable_article_key`. A part is `{progressivo, commi_dal, commi_al, url}` (mcp-legal-it 3.0.x's shape;
    `url` is the part's `caricaArticolo` page, which opens only in the article page's session). It also names a
    part from a request (`normalize_range`, `normalize_comma`, `range_holding`) and keys its page
    (`part_cache_key`: «<URN>#commi701-800»)
  - A part as an entry of its own (G-387 (a), G-389; spec `docs/superpowers/specs/2026-10-29-normattiva-article-parts-design.md`):
    the article plus its comma range, `NormaVisitata.parte` ("701-800"), written in `norma_data` only for a part.
    The first part has no `parte`: what the URN serves, with the request, keys and text of before (rule 23). A
    request names a part by `parte` or by a `comma` it holds (`_part_request`, `_name_the_part`: the ranges from the
    act's tree the existence check has just read; a comma of part 1 or of a whole article is the article, and so
    is part 1's range; a comma past the last range, a range the tree does not list or a range of an article it
    lists whole is a 404 in words; an unreadable tree is never «does not exist»: with a `comma` it is a 503 in
    words (which part holds the comma cannot be told, and part 1 must never be stored as if it did), with a `parte`
    the reader decides from the article page, with neither the request fails open as before (gotcha 24); EUR-Lex
    articles have no parts). `NormattivaScraper.get_document` reads a part with `_get_part`:
    the page kept under its key, else `read_part_page`, which reads the article page (the request's URN, its date)
    and then the part's `caricaArticolo` page in one aiohttp session with its own cookie jar (Normattiva answers
    500 without the article page's cookies; the shared session's single jar would mix two parts read at once) — or,
    while its act is open (`ActSessions`, G-652), the part's page alone in that session (`_read_part_in_open_act`:
    Normattiva takes about 18 s for the page of an article of fourteen parts and 2 s for a part; never for a past text,
    and any doubt reads the article page first) —, the address from the article page's tree, the shared client's rate limit and retries. A range the page no longer
    lists is refused with today's parts (Q3), never another range served; part 1 asked as a part (a tree the request
    could not read) is refused, never kept under a second key. The text is the same extractor's on the
    part's page, checked to open on the part's first comma; never the AKN export (the whole article). The answer's
    `url` is the key, «<URN>#commi701-800» (on Normattiva it opens the article); `validity` and the notes are read
    from the part's page (it states its window but not the act's `act_updated`), `parti` from the article page;
    `testo_parziale` is true (also when the article page has left the cache and `parti` is null). After a restart a part's page is read again in its session, never requested by its
    key (`_page_left_the_cache`)
  - `massimario_portal.py` — one element of the Massimario portal (MERL-T's internal
    `/fetch_massimario`, and the store's build with `--portal`), behind a firewall, so paced
    (≥ 1.5 s, the environment can only slow it down), the client's own retries off, a 403 or
    429 is a stop (`429` to the caller).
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
  - `act_dates.py` — acts cited by year only → their full date, through Normattiva's
    resolver, verified by the page's title (type, year and number; State acts of nine
    kinds only, because the resolver answers a regional URN with the State's act of the
    same number), found dates cached a year. `complete_year` serves a search
    (see Date System), `lookup_year` the same with whether the year stood only because the
    source did not answer (`/fetch_norm_links`); `resolve_many` serves MERL-T (`/resolve_act_dates`).
  - `decisions/` (in `services/`) — court decisions behind `POST /fetch_decision`:
    `model.py` (identity and reference), `citation.py` (a decision cited in words → its
    reference, the palette's patterns in Python, pinned to the golden file's `decision_citations`),
    `italgiure.py` (Cassazione, Italgiure's Solr),
    `pdf_text.py` (the Cassazione's text from the court's PDF), `corte_cost.py` (Corte
    costituzionale open data, range bundles on disk), `corte_cost_massime.py` (the Court's massime
    under each article, behind `POST /search_corte_cost_massime`: the three massime bundles on disk,
    an index from `norme`/`parametri` to the source convention's article identity in a SQLite file
    beside them, rebuilt when a bundle changes; G-281), `curia.py` (the Court of Justice and the
    General Court from the Publications Office's repository, CELLAR: a SPARQL query finds the
    case's judgment, joined cases included, then its Italian XHTML or, before about 2009, the
    former HTML; design 2026-10-12 §4), `giustizia_amministrativa.py` and `tar_seats.py` (the
    Consiglio di Stato, the C.G.A.R.S. and the TAR from giustizia-amministrativa.it: the portal's
    search form, read from the page each time, then the page the portal renders for the measure
    (G-650; the court's former XML gives the day only); the 29 seats, a copy
    of `conventions/sources/tar-seats.json`; design 2026-10-12-administrative-courts), `hudoc.py` (the
    European Court of Human Rights from HUDOC, the Court's own database with no official API: one search by
    application number, exact rows of the two official kinds of document only, `HEJUD` and `HFJUD`, never a
    translation; then the text of the version first published, the other one only when that text says the
    judgment was done in the other language; one request at a time, one attempt, and after a 403 or a 429
    none for thirty minutes, `SourceRefused`; the identity is the first application's number and year with
    the day of the judgment, `Identity.data`; design 2026-12-12-ecthr-reader), `resolver.py` (one outcome, lookups
    cached per archive), `http.py` (the readers' own `ThrottledHttpClient` and honest
    User-Agent); behind `POST /search_decisions` and `POST /fetch_decision_pdf`: `search.py`
    (an article or a topic as one Solr query), `search_route.py`, `pdf_route.py`; behind
    `POST /search_eu_case_law`: `eu_case_law.py` (the Union's courts' decisions that cite an article,
    from CELLAR).
  - `authorities/` (in `services/`) — the measures and soft law of the independent authorities, the
    Garante privacy and CONSOB, behind `POST /fetch_measure` and `POST /search_measures` (design
    2026-12-12-authorities-soft-law; ported from mcp-legal-it's readers, whose Apache-2.0 notice the
    two site modules carry, with `LICENSE-mcp-legal-it` beside them). `model.py` (the identity: the
    authority, the kind where the authority numbers each kind apart, the date and the number, a
    string; the reference a request carries; a number's closed alphabet, with no «:» and no «_»),
    `citation.py` (a measure cited in words → its reference, pinned to the golden file's
    `measure_citations`: the authority must be written by a name that is its alone, a bare «Garante»
    counts only beside a «doc. web»; of two kinds written the first is the measure's, the other an
    act it cites; the measure's own date is the one written before its number or within a few
    characters after it, a date further on is another act's, and one that disagrees with the year
    beside the number makes the words unreadable), `http.py` (the readers' gate, below), `html_text.py` (the text
    rule), `garante.py` (the portal's search and a document's print page), `consob.py` (the
    Bollettino's search and a document's page), `resolver.py` (one outcome; the copies),
    `routes.py`.
    - **The gate** (`SiteGate`): one request at a time to each site, at least a second after the last
      one to the Garante's and three to consob.it (its `robots.txt`: `Crawl-delay: 3`), each sent once
      (`max_retries=0`: a timeout is not retried either). A 403 or a 429 closes the gate to that site
      for ten minutes, and every request fails at once without leaving (`GateClosed`); the client's own
      403 for an address the egress list does not hold is not the site's and does not close it. Never send
      these sites a request outside the gate, and never lower its intervals.
    - **A page's address is never built.** CONSOB publishes `/-/delibera-n.-23257` and
      `/-/delibera-n-23623`; the dotted form of the second is a 404. A document is opened only at the
      address a search result gave (`page_of`: https, `www.consob.it`, under `/web/area-pubblica/-/`,
      a slug `is_slug` accepts), and a request names a page by that slug, never by an address.
    - **Identity.** The Garante's is read from the document's own page, so that it is the same
      however the document was reached: the register line, a paragraph of its own and nothing more
      («Registro dei provvedimenti n. 112 del 30 marzo 2023»: a paragraph of prose that opens by
      quoting another measure's line is not one; the day from that line, or from the title when the
      line's is not a day: the source has typing mistakes there). CONSOB's is read from the
      Bollettino's list (the kind and the number a title opens with, the act's date the list gives:
      a delibera's page does not state its date in a fixed place), so a numbered lookup always goes
      through the list. A document with no number is identified by what opens it and the day it
      bears (the owner, G-752 and G-753): a Garante document with no register line by its web
      document number and its title's day (key `garante_privacy:docweb:1712680`), a CONSOB document
      with no number by its page and what it is (`genere`, from the start of its title, a closed
      list: avviso, orientamenti, comunicazione_congiunta, documento), the day from the list or its
      title (key `consob:pagina:<page>`). One that bears no day (an FAQ) has no identity: read, never
      stored.
    - **Looking one up.** The Garante: the portal's search for the phrase «Registro dei
      provvedimenti n. N del», bounded to the year (its date field is the document's own date), the
      documents dated to the day asked for opened first, at most four, each kept only if its own
      register line says that number and that day; more candidates than were opened, and none the
      measure, is `non_verificabile`. A web document number in the citation, or found before, is
      read first and alone, and an absence remembered for the number never hides it (the copies'
      key does not hold it). CONSOB: the number as a word in the list of its kind;
      **the Bollettino bounds the day of publication, not the act's** (measured on 12 December 2026:
      a communication of 4 July published on the 7th is listed under the 7th, and only there), so
      a lookup asks from the act's day, or its year's first, to a year later. At most three pages
      of the list are read: a longer one that names no such measure is `non_verificabile`, never
      `inesistente`, and is not remembered; a list that states no total is whole only when its page
      is not full. **`inesistente` is claimed only where the source is known to be whole**: a Garante
      number of a year before 2012 (the register starts at the end of 2011) and a CONSOB act of a year
      before 2020 or of no year the request names (the Bollettino's depth is not measured: the issuers'
      regulation of 1999 is not in it) are `non_verificabile`. What a search listed opens with its page alone (`remember_listed`), unless the
      list gave that kind, number and day to two pages.
    - **The text** (root rule 23): blocks between block-level boundaries, a `<br>` a line end, the
      markup's ASCII whitespace one space, each line stripped at its edges, nothing else changed
      (the non-breaking spaces inside a line stay). A Garante measure's text begins at its register
      line: the lines above it are the portal's (links to press releases, which grow over time, the
      web document number, the title) and are served apart as `intestazione`, outside the
      projection, or every mark would move the day a link is added. A document with no register
      line, and a CONSOB document, is its whole element. `tests/test_measures_text_frozen.py`
      (synthetic pages) and its `_local` twin (real pages in the git-ignored
      `fixtures/measures/private/`) hold the projections as a SHA-256 and a length; the freeze binds
      from the pull request that first stores a mark on a measure.
    - **Read on request, kept briefly, never an archive** (the owner, G-531): a document 24 hours
      (`measures_found`), an absence and a page of a search an hour, a failure never;
      `sweep_measure_caches` deletes the expired copies on the decisions' beat. A page that is not
      what a reader knows (`SourceChanged`) is a failure of the source, never «not found».
- **`tools/`**:
  - `norma.py` — core models `Norma` / `NormaVisitata` (both with
    `to_dict()`/`from_dict()`; `NormaVisitata` implements hash/equality and is
    the primary container across the API)
  - `urngenerator.py` — URN generation · `treextractor.py` — article trees. One page, one
    download: a Normattiva tree is parsed once in its widest form (section labels and
    metadata, key `…|details=True|metadata=True`) and every other variant is cut from it
    (`_narrow`: drop the labels, drop the metadata), so the existence check, a range and the
    index the web opens no longer fetch the same page three times. On an act whose tree is not
    cached, an undated request that names no annex (a default annex only for the c.c., c.p. and
    c.p.c., the codes measured) reads its first article's page first and
    takes the tree from it (`NormaController._tree_from_article_page`, `seed_tree_from_page`;
    owner, G-646): that page carries the act's index, identical to the act page's on 27 of 27
    pairs measured, and the read needs it anyway, so the first article of a code costs one
    request instead of two (art. 2043 c.c. cold 8.8 → 4.6 s, T133). A dated request, a range
    (its tree is read first) or a page with no index goes the old way; the page is kept for the
    read only when the tree holds that article in that part (for an article an act does not
    hold Normattiva answers another page). A EUR-Lex tree reads the
    page from the scraper's own copy (namespace `eurlex`, same URL) and leaves the page it
    visited there, only when it parsed into articles: one browser visit serves the tree, the
    rubriche and the articles (`tests/test_tree_variants.py`). The Normattiva page comes
    through the shared client (its rate limit and host check, one attempt as before), and
    no URL is visited, by the client or the browser, unless `is_allowed` and its host is
    Normattiva's or EUR-Lex's (`_source_of`): `POST /fetch_tree` passes the caller's URL here
  - `text_op.py` — text parsing **and** date handling (see Date System)
  - `article_suffixes.py` — the ordinal table (`bis` … `quinquagies`, 2 to 50) every
    article-number regex reads, longest-first so a short entry cannot claim the
    head of a longer one. A leaf module, imported by `nl_parser`,
    `citation_linker`, `alias_resolver` and `services/akn_parser`; mirrored by
    `apps/web/app/src/utils/articleSuffixes.ts`. Nine private copies each stopped at
    `decies`, so "art. 25-terdecies" resolved to art. 25-ter — an article that
    exists, which is why nothing looked broken. `ORDINAL_SPELLINGS` pairs the two
    spellings of 9, 15, 16, 18, 19 and 20 (`other_ordinal_spelling`): Normattiva uses one
    per act («391 novies» c.p.p., «21 nonies» l. 241/1990), so `create_norma_visitata_from_data`
    takes the act's spelling when the other one was asked (`_source_spelling`) and the URN
    is the act's; `normalize_article_key` keeps the spelling it is given, since its keys
    are what `/fetch_rubriche` and the fingerprints answer
  - `sys_op.py` — `PlaywrightManager` singleton (browser pooling), reached through
    `get_playwright_manager()`
  - `browser.py` — Playwright imported only when a browser is needed (`async_playwright()`), and
    `BrowserUnavailable` where it is not installed: the desktop app ships without it and downloads
    it on request (G-765). The container installs it as before
  - `config.py` — rate limiting, cache size, Redis (`REDIS_ENABLED`, `REDIS_URL`)
  - `map.py` — act-type mappings, plus the act tables the resolver reads
    (`ATTI_NOTI` 61 aliases, `ATTI_DENOMINATI` 200 aliases over 81 acts, built
    from the reviewable `_ATTI_DENOMINATI_SPEC` rows) and `codice_urn(name)`,
    the **case-insensitive** lookup into `NORMATTIVA_URN_CODICI` — six keys
    carry capitals ("codice del Terzo settore"), so a bare `in` test missed
    them and those codici lost their default annex. `ANNEXED_ACTS` (with
    `act_default_annex`) does the same for an act cited by type, date and number whose text
    is its annex: the TULPS is annex 1 of r.d. 773/1931 (G-351), so «r.d. 773/1931, art. 86»
    is stored and keyed with `allegato: "1"` and its URN is `…;773:1~art86`; so are the legge
    fallimentare (r.d. 267/1942), the c.p.p. minorile (d.P.R. 448/1988) and the testo unico sulle
    successioni e donazioni (d.lgs. 346/1990), whose decree's own art. 1 approves the annexed text
    (found on 25 October 2026; no other act of the codes table or of `ATTI_DENOMINATI` has that shape). A code's
    default annex and such an act's annex are never named in a citation (`sources.py`, and
    the server's, the web's and MERL-T's copies); the TS mirrors and MERL-T's copy of
    `ANNEXED_ACTS` are pinned to this one by their tests. `ANNEX_SIGLE` / `ANNEX_HEADINGS`
    (keyed «<decree>:<annex>») give an annex of a code's decree, or an act of the codes table,
    a sigla and a heading of its own (G-369: «disp. att. c.p.a.», «c.p.m.g.», «disp. att. c.p.p.»);
    `sources._named` reads the sigla by the annex a norm sits in, so another annex of a code's
    decree is never the code, and an annex with no sigla is cited by the decree with
    «(Allegato N)». The parser reads each sigla back as the code and its annex; the same
    copies are pinned the same way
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
  - `act_resolver.py` — `resolve_atto(name)` maps an act named the way a lawyer
    writes it ("statuto dei lavoratori", "TUSL", "del D.Lgs. 231/2001") to
    `{tipo_atto, data, numero_atto}`, over the `ATTI_NOTI` / `ATTI_DENOMINATI`
    tables in `map.py`. It **never guesses**: an unrecognised name returns `None`
    and `suggest_acts()` offers near misses. Chained after the exact-match paths
    in `alias_resolver` and `nl_parser`, so nothing that resolved before changes.
    `AMBIGUOUS_NAMES` («T.U.E.», «TUA») resolve to nothing: `ambiguous_act` names, for each act,
    a name the tables resolve, which `/parse_query` offers as `ambiguous` (G-577).
  - `dated_names.py` — the names whose act follows the date (G-577): «TUIR», «TUR», «TUIVA» and
    their long names are the old d.p.r. until 31 December 2026 and the new testo unico, the annex
    («allegato 1») of d.lgs. 117/2026, 123/2025 and 10/2026, from 1 January 2027, each span with a
    one-line `notice`. `resolve_atto(name, day)` and every reader above it take the day; today in
    Rome when none. Only a typed name is read this way: a saved note holds the act's fields, and
    the fetch never consults the table. They are not presets, since the YAML layer is read first
    and is fixed. A name typed with an act's number or year is that act on any day
    (`act_resolver.act_typed_with`: «art. 81 TUIR 917/1986» is the d.p.r., «TUA 152/2006» the
    codice dell'ambiente), and with another act's number reads nothing.
  - `regional_law.py` — `local_law`, `cites_local_law`, `local_act_type_refusal` (G-577; the
    regional patterns are mcp-legal-it's, LI-086): a regional law, or a law of the Province of
    Trento or Bolzano («l.p. 9/2018», «legge 9/2018 della Provincia autonoma di Trento»,
    «Landesgesetz»), is never read as a State law. The search's reading refuses it first
    (`refusal: "regional_law"` or `"provincial_law"`), `parse_nl_query` and `resolve_atto` read
    nothing, the fetch answers 400 with the kind's sentence (`LOCAL_LAW_REFUSALS`) and
    `/fetch_norm_links` `not_linkable`, so no Normattiva address is built for one (Normattiva
    would answer the State's act of that number). `citation_linker` takes each such citation
    (`local_law_spans`, the article before it included, a list of articles too) before its
    passes, and ends the context there.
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
  - `tls.py` — the verifying SSL context for Italgiure, which serves an incomplete chain:
    the missing intermediate ships in `tools/certs/` and is trusted only under its SHA-256
    pin. Never "simplify" it into turning verification off (`tests/test_tls_italgiure.py`
    fails).
  - `sources.py` — the convention for legal sources as this API holds it (spec
    `docs/superpowers/specs/2026-10-04-source-convention-design.md`, golden file
    `conventions/sources/golden.json`, `tests/test_sources_golden.py`):
    `normalize_norm_urn` (any spelling of a norm → its identity: the resolver wrapper,
    version markers cut, Normattiva's alias form of a code, `decreto legislativo` /
    `decreto-legge` tokens, a ministry-form decree), `eu_identity` (`celex:32016R0679~art5`;
    `generate_urn` keeps building the EUR-Lex page) and `cite_article` / `cite_act`, the
    owner's citation style with every form he decided (the web's `utils/citation.ts` and
    the server's `norms/citation.ts` take the forms decided on 4 October, and the golden
    file, with the plan's PRs 1 and 2). `/parse_query`'s `display` is `cite_article`, or
    `cite_act` for a query with no article. A year-only URN and anything that is not a NIR
    URN pass through `normalize_norm_urn` unchanged
  - `nl_parser.py` — natural-language query parser ("art. 3 cc" → params),
    exposed at `POST /parse_query`. Every label the source convention writes reads
    back to the norm it was written from (`tests/test_nl_parser_convention.py`, driven
    by the golden file): «d.l.», «l. cost.», «r.d.l.», «d.lgs.lgt.», «1° settembre»,
    and «(Allegato A)» / «(All. A)», sent on as `annex`. A single article's comma
    («art. 1, comma 773, l. 296/2006», «co. 773») is sent on as `comma`, a part's
    label («art. 1, commi 701-800, …», «art. 1 (commi 701-800) …») as `parte`; after a
    list or a range of articles neither. The Costituzione has no
    number and no date: a type that reads as it next to either is refused, never
    guessed («l. cost.» was once read as `cost.`)
  - `alias_resolver.py` + `preset_aliases.yaml` — preset aliases (`gdpr` →
    Regolamento UE 2016/679); runs before the NL parser
  - `norm_query.py` — `read_norm_query(query)`: the search's reading, the preset aliases then the
    parser, which `/parse_query` and `/parse_query_batch` share so they cannot drift; and
    `act_names()`, the names that name an act on their own (`/fetch_alias_catalog`'s `act_names`)
  - `act_identity.py` — `identifies_act(params)`: a reading names an act when its type needs no
    number, or has its number and its date («art. 2 d.m.» reads and names none). The types that
    need them are a copy of `conventions/sources/numbered-act-types.json`
    (`tests/test_act_identity.py` compares them); the citation linker's context reads the same list
  - `article_clause.py` — the clause after an article («comma 1», «secondo comma», «par. 1», «n. 3»,
    «lett. b)»), one source for `nl_parser` and `citation_linker`: a clause is the article's, never
    the act's («art. 4, n. 7, GDPR» was regulation n. 7; «art. 82, par. 1, GDPR» read as nothing).
    A «n.» followed by «/» or «del» is an act's number and is left to the act
  - `act_resolver.AMBIGUOUS_NAMES` — spellings that name two acts, refused by the resolver and the
    parser so the search asks instead of guessing; kept by hand and short («T.U.E.»: the testo unico
    edilizia or the Treaty; «TUE» without dots stays the Treaty)
  - `citation_linker.py` — citation detection in article text, emits
    `{start, end, display_text, article, act_type, date, act_number}`; exposed at
    `POST /extract_citations`. EU acts ("regolamento (UE) 2016/679, art. 5",
    "art. 5 del regolamento (UE) 2016/679", "direttiva 2002/58/CE") go
    through `nl_parser`'s shared pattern, with the marker mandatory for
    regulations — a bare "regolamento n. 5/2020" in a text is a national
    one. A bare "art. 7" after a numbered act inherits its number and year,
    not only its type. An ordinal suffix is read spaced, joined or hyphenated
    («615 bis», «615bis», «615-bis») and always emitted as `615-bis`; before
    2026-10-07 only the hyphen was read and the other two came out as art. 615,
    so MERL-T's citation edges built from them may point at the wrong article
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
    `_load_soup` always went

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

## Key API Endpoints

POST unless noted, JSON bodies.

- `/fetch_norma_data` — build norm structure from params
- `/fetch_article_text` — fetch article text (array response)
- `/stream_article_text` — stream results as NDJSON, one object per line; with `"end_line": true`
  in the body, every stream the server ends itself closes with `{"kind": "end", "sent": N,
  "total": M}` (after a `time_budget` line too), so a body that stops without it was cut on the way
  (G-488). Only on request: the search panel as it is and the archive read every line as an article
- `/fetch_brocardi_info` — 410 Gone: Brocardi is no longer a source (D-078)
- `/fetch_all_data` — article text and `norma_data` (and `validity`) in one call
- `/fetch_tree` — article tree for a complete URN. An article Normattiva splits into parts is one
  article with its parts: «1 (commi 1-100)» … «1 (commi 1301-1364)» are entries `{numero: "1", parte,
  commi, label}`, the first with `parte: null` (the article), each other with its range («101-200»),
  the article's URL for all; `count` and the annex's `article_numbers` count the article once. They
  were 14 «articles» numbered «1 (commi 101-200)» (and the existence check found no art. 1); the
  persistent keys carry `|parts`, so a tree stored before is read again
- `/parse_query`, `/extract_citations` — NL parsing and citation detection. `/parse_query`
  answers `identifies_act` beside `recognized` (`act_identity.py`). A dated name («art. 1 tuir»,
  `tools/dated_names.py`) is read at today's date in Rome: `parsed.annex` when the act's text is an
  annex, and a top-level `notice`, the one line to show with it. A regional or a provincial law is
  not recognised, with `refusal: "regional_law"` or `"provincial_law"`. An ambiguous name («art. 1 tua», «T.U.E.») is not recognised, and
  `ambiguous` lists `{name, parsed, display}` for each act it could mean (G-577). A recital clause
  («considerando 26 GDPR», «cons. 26 reg. 2016/679», lists and ranges up to 150; spec
  `docs/superpowers/specs/2026-11-17-eu-recitals-design.md` §3) is taken out first by
  `tools/recital_clause.py` and the rest read as today (`read_norm_query`): the answer is
  recognised with `parsed.recital` and no `urn`; `display` is the recital's citation
  (`sources.cite_recital`), «considerando 26» with no act, nothing when refused. A top-level
  `refusal` is `recital_not_eu` (not an EU regulation or directive) or `recital_with_article`; a
  refused `parsed` keeps the act's fields only, never `article`. A clause with no act read is
  `source: "recital"`. An article of an act with no recitals («art. 2043 c.c. considerando 5
  anni») reads as before, the clause ignored: there «considerando» is the gerund
- `/parse_query_batch` — `{"queries": [...]}`, 1 to 200 strings of 1 to 200 characters, the body
  at most 48 KB (anything else a 400 that names the limit) → `{"results": [{recognized, parsed,
  source, identifies_act}]}` in order: each read as `/parse_query` reads one (`read_norm_query`),
  a recital clause and a regional or provincial law answered as not recognised, a dated name's `notice` beside
  `parsed`, and no further — no URN, so no request leaves, nothing cached or kept. It logs the count, the
  failures and the duration, never a string, and an error by its type only: the strings are the
  citations of a document the user may hold confidential (`tests/test_parse_query_batch.py`
  captures the records). Priced 3 points by the server's scrape gate; routed by the ingress's
  `/parse_query*` and Vite's prefix. For «Analizza documento»
  (`docs/superpowers/specs/2026-10-29-document-analysis-design.md` §4.4)
- `/fetch_norm_links` — the links of a filing (`docs/superpowers/specs/2026-10-31-document-hyperlinks-design.md`
  §3.1): `{"norms": [{act_type, act_number?, date?, article, annex?}], "pin_day"?}`, the readings the
  page holds (never a query string or a passage), 1 to 200 norms of at most 30 distinct acts, one
  article each, the body at most 48 KB (anything else a 400 that names the limit) →
  `{"results": [{href, reason}]}` in order, `href` only with `ok`. Each norm goes through
  `resolve_norm_address`, the address half of `create_norma_visitata_from_data` that both share,
  `strict`: the fetch keeps its guesses, the link refuses them. `date_incomplete` (the lookup ran
  and found no date for the act, so the year stood: the `-01-01` fallback is never looked up nor
  sent; a lookup the network failed or past its budget is `source_unavailable`, told apart by
  `act_dates.lookup_year` and `urngenerator.read_request_date`), `article_missing` (not in
  the part's index), `ambiguous_part` (in the body and an annex, or two annexes, and the norm names
  none; `annex` '' or a number is the user's choice), `source_unavailable` (an index, a lookup or
  EUR-Lex that does not answer, an existence left unknown: never the body by default, never the AKN
  index's answer, which has no parts), `not_linkable` (names no act, a range or a list, an address
  off the two hosts). The address is the text in force fixed to `pin_day` (`!vig=<day>`), today in
  Rome when absent (G-395; a later day is a 400); an EU act links its EUR-Lex page once its tree
  holds the article. A range or a list is refused before any request. The whole call has
  `LINKS_BATCH_BUDGET` = 20 s, the acts four at a time, each act's norms in turn; an act whose date
  or index did not come gives its other norms the same reason without asking again (a failure is
  not cached, and each retry would hold the shared client's queue toward Normattiva): what is not
  settled in time is `source_unavailable`. It logs the counts, the
  reasons and the duration, never a norm: every line on its path that names an act, an article or
  an address (`resolve_norm_address`, the existence check, `urngenerator`, `treextractor`,
  `act_dates.complete_year`, `eurlex_scraper.get_uri`, `eurlex_fetch`, `text_op.parse_article_input`, the shared client's
  warnings, which name the host only) is at debug, which the deployed app does not write
  (`tests/test_fetch_norm_links_logs.py` fakes the network under the shared client, reads an act
  with annexes, whose labels may name a code, and captures both kinds of record). Priced 5 points by the scrape gate; routed by the ingress's `@legal` and
  Vite's proxy, its own prefix on both
- `/fetch_rubriche` — article titles and repealed articles for an act, from the
  AKN index, and the act's `title` (`presentable_title`: no Gazzetta code, no
  amendment brackets, accents restored; `''` when there is none), so the
  dossier names an act with one call. An EU act's title is its subject («relativo
  alla protezione delle persone fisiche …») from the page the tree is read from
  (`_extract_eurlex_title`: the OJ's `eli-main-title`, the consolidated
  `title-doc-last`, the legacy page's `DC.description`; a run with no date line, a
  Treaty's, gives none). `get_tree` keeps no failed or empty tree, in memory as on
  disk (`_no_tree`), so a page EUR-Lex's firewall refused is asked again. Always 200: a failure is
  an empty answer (with `error` when the handler itself failed), which the web
  does not cache. Structure only: it never carries the
  display text
- `/fetch_recitals` — every considerando of an EU act (`regolamento ue` /
  `direttiva ue`) in one call: `{recitals: [{number, text}], count, url}`.
  Routed by the ingress's `@legal` and Vite's proxy, behind the login
  (ADR-001), priced 1 point by the scrape gate (the default; spec
  `docs/superpowers/specs/2026-11-17-eu-recitals-design.md` §8).
  Reads the OJ page the tree already uses; a consolidated text has no
  preamble and answers an empty list. Normattiva acts get a 400. The text
  is a data contract like `article_text` (root rule 23, spec
  `2026-11-17-eu-recitals-design.md` §7): a paragraph's text nodes join with
  no space of ours, a footnote call (modern markup) goes with the whitespace
  before it, ASCII whitespace runs become one space, the no-break space stays;
  a legacy paragraph without «(N)» joins the recital before it with `\n` once
  the next recital arrives. `tests/test_recitals_text_frozen.py` holds each
  recital's projection (SHA-256 and length); it binds from the web's PR 4a of
  that plan. EU article text read from the Official Journal's markup has its
  own guard, `tests/test_eurlex_article_text_frozen.py`, binding now (the
  consolidated markup has none yet)
- `/fetch_act_fingerprints` — `{urn}` → a sha256 per article of the act's
  AKN text plus, for the codici, the FRBRWork date of each article (the day
  its current text came into force). `urn` is the act's full URL as
  `norma_data.url` gives it (`https://www.normattiva.it/uri-res/N2Ls?urn:nir:…`),
  not a bare `urn:nir:` string; an article suffix (`~art2`) is stripped. A
  change detector, never the text: a client refetches only the articles
  whose hash moved. `available: false` with empty maps when there is no AKN
  index, or an index without fingerprints — the caller must then refetch
  everything, not conclude nothing changed
- `/fetch_decision` — one court decision: `{corte: cassazione | corte_costituzionale |
  corte_giustizia_ue | tribunale_ue, numero, anno, archivio?, sezione?}` (the two courts of the Union
  by their case, C-634/21 as 634 and 2021, decided by the owner, Q10 of the 2026-10-12 design; a joined case answers the first case's judgment with the notice `causa_riunita`, two
  judgments of one case are `ambigua`; `consiglio_di_stato | cgars | tar` with `provvedimento?` (the
  kind, the ECLI's suffix: `sent`, `ocau`…), `tipo?` (`sentenza | ordinanza | decreto`), and for a TAR
  `sede` (a slug of `tar_seats.py`) or `regione`: no kind named is a sentenza, and a year holding
  none is `ambigua` with what it holds; a region is searched at each of its seats, the seat found
  told by the notice `sede_dedotta`; pareri left out) → `esito` trovata (identity, attributes, whole text,
  source) and ambigua 200, non_trovata 404 (with the reason and the archive's start),
  fonte_non_raggiungibile 503, richiesta_non_valida 400, errore_interno 500 (a bug: a fixed
  body). That is every answer the handler writes; the others carry no `esito`: the per-IP
  rate limit's 429 `{"error": …}` and the login gate's 401/429 through the ingress (both
  before the handler), and the framework's own 405 (a method other than POST or OPTIONS),
  408 (a stalled body) and 413 (over 16 MB; 1 MB behind the ingress, whose own page
  answers). Italgiure (TLS pinned, own client) and the Corte costituzionale open data
  (bundle on disk; when its refresh fails, the copy on disk still confirms a decision it
  holds for an earlier year, and a number it does not hold is a 503, never `non_trovata`; a year
  before the current one is read from a copy of the 2001-today bundle, 56 MB and about 9 s to fetch,
  for up to 30 days when the copy was written from the 15th of January after that year, not for a day
  only: 242/2019 took 7.9 s for that download, 0.07 s from the copy, 13 December 2026). The court's
  head (name and bench) is laid out apart from the epigrafe it opens, so its short lines never change
  how the epigrafe's are joined; a record with no text yet gets no head, so it still reads as a
  decision without its text.
  The Corte costituzionale's decisions link to the court's page; the
  Cassazione's have no source link. Lookups cached per archive: found 30 days, absent 1
  hour, a decision found without its text 24 hours (with the notice
  `testo_non_disponibile`; `attributi.testo_assente` says why only when the source did:
  `oscuramento` or `valutazione_oscuramento`), a text read from the archive's field
  instead of the PDF 24 hours too (notice `testo_da_archivio`), errors never. Expired entries are swept at
  start and every six hours (`sweep_decision_caches`). Design:
  docs/superpowers/specs/2026-10-01-sentenze-design.md
- `/search_decisions` — the decisions that mention an article or a topic:
  `{norma?, tema? | maschera?, corte?: cassazione | corte_costituzionale | giustizia_amministrativa | corte_edu, archivio?: civile | penale, modo?: indice | testo, pagina?, anno_dal?, anno_al?}`.
  `maschera` (G-738) is `{tutte?, frase?, nessuna?}`, each at most 200 characters: every word, these words in
  order, none of these words, each term quoted (Solr `ocr`, FTS5), so no syntax of the user's reaches a source;
  a topic and a mask together are a 400, a mask with no word to look for too. `corte: "corte_costituzionale"`
  (words only; a `norma` is a 400) answers from a local index of the court's open data, 1956 to today
  (`decisions/corte_cost_search.py`: SQLite FTS5 over the text `to_decision` serves without the court's head, so a
  judge's name never finds every decision they sat on, built from the range bundles
  on disk into `download/cache/corte_cost/index-v2.sqlite3`, rebuilt when a bundle is newer or after a day; 18,554
  decisions 1981–2026 in 21 s and 451 MB, measured 12 December 2026; the build writes year by year, one year's rows
  in memory at a time, into `.building` and `os.replace`s it). A search takes 2–10 ms for a rare word and 20–65 ms for
  a common one («danno», 3,193 matches: 17 ms; «di», every decision: 65 ms), measured on that index through
  `_search` once the OS cache is warm (the first query after a cold read takes 0.3–0.5 s); `snippet()` runs on the
  page's 20 ids only (it ran on every match before and a common word took 0.5–3.4 s). Each mask field is at most 80
  characters and 12 words (a word at most 40 characters), for every court: more is a 400 `richiesta_non_valida` on
  `maschera`, because the sources would cut it unseen (the topic is still cut). While the first build runs past 25 s
  the route answers 503 `fonte_non_raggiungibile` with `in_preparazione: true`; a build that fails is logged
  (`failure(exc)`) and not retried for an hour, the old index serving meanwhile, and with none the 503 has no
  `in_preparazione`. `corte:
  "giustizia_amministrativa"` (words only; a `norma` or a range of years is a 400) asks the portal's own search
  (`decisions/ga_search.py`, G-737): its word fields «tutte le seguenti parole», «la seguente frase», «non deve
  contenere» take the mask (a topic is the phrase), a page of 20, newest first, the Consiglio di Stato, the
  C.G.A.R.S. and every TAR; page N is one GET of the form's action with the words and `cur` (the portal's own
  paging link, no session), after the search page for the action. Each row is read as the lookup reads one
  (`read_row`, without the title's link, which this list draws as «#»), its court and seat from the name it
  writes (a name the seats' table does not hold is a changed source); a parere or a row with no ECLI is left out
  and counted in `esclusi`; `frammento` is the portal's snippet and its `<em>`. Cached a day under
  `ga-search:v1`; `archivio_dal` null, no `anni`. Measured 12 December 2026 (11 requests): 0.4 s a request,
  «perdita chance» 11,576 measures. `corte: "corte_edu"` (words only; a `norma` is a 400; years allowed, as a range
  of the judgment's day) asks HUDOC's own full-text search through the reader's `HudocReader.search_page` (its pace
  and its half-hour pause after a refusal; `decisions/ecthr_search.py`): judgments only, shown in English and French
  (`lingue: ["en", "fr"]`). The words are also looked for in the Italian translations (G-807, G-820; `lingue_cercate`
  adds `it`), which are searched, never shown: page N of the translations gives its ECLIs only (checked to be a
  judgment's before they enter a query), one more request finds the English and French rows of those ECLIs, read as
  the others, and the two sets are merged, newest first; an Italian row with no ECLI or no original is counted in
  `esclusi`. The translations are few (974 documents in December 2026, about half the judgments against Italy since
  2015): the answer carries `avviso` saying so. Three paced requests a page, 45 s for the whole; a failure of any is
  the page's 503, never the official page alone. Each word is
  quoted, the phrase one quoted string, an excluded word `AND NOT ("…")`. The rows are merged per first application
  and day (a judgment's English and French rows are one; the first application is the one its ECLI names, as the
  reader chooses it, `hudoc.first_application`, so a hit and the judgment it opens have one identity; two rows on two
  pages list it on both), the case's name in Italian in `attributi.parti`, its ECLI in `attributi.ecli`
  (`italian_name`), `attributi.data_decisione` the day, `sezione: grande` for the Grand Chamber; `totale` is HUDOC's
  count of documents in both languages, so `totale_approssimato: true`; no `anni`, no `frammento`; a row the reader
  cannot identify is left out and counted in `esclusi`. Cached a day under `hudoc-search:v2`. Measured 13 December
  2026 (2 requests): «medical negligence» 2015–2020, 465 documents. The rest of this entry is the Cassazione's:
  → `esito` risultati (a page of 20 with `totale`, `modo`, `archivio_dal`, `anni` (`[{anno, n}]`,
  the matches per year of the decision's number (its deposit year), newest first, over every year
  whatever the range; absent when the archive sent no facet), and per decision its identity, attributes, `trovata` and `frammento`; cached a
  day; the range bounds the deposit year as a filter query, 1900 to this year, one bound alone is
  open), non_supportata, richiesta_non_valida
  400, fonte_non_raggiungibile 503, errore_interno 500 (a bug: a fixed body). Italgiure only,
  the last five years; the index serves codes and the Constitution, any other act goes to the
  text search, and an act no way can phrase (an EU act among them) answers non_supportata. Design:
  docs/superpowers/specs/2026-10-05-norms-decisions-search-design.md
- `/search_eu_case_law` — the decisions of the Court of Justice and the General Court that cite an
  article of a regulation, a directive or a decision of the Union: `{celex, articolo}` (the act's CELEX,
  `32016R0679`; the article as digits, 1 to 9999; both checked against strict patterns before they enter
  the SPARQL query) → `esito` risultati (`decisioni`: `{corte, causa, ecli, data, tipo, celex, identita}`
  newest first, `identita` = `{corte, numero, anno}` as `/fetch_decision` takes it, `tipo` JUDG | ORDER |
  OPIN_AG, the Advocates General's opinions included; `totale`; `troncato` when the query hit its 500-row
  limit; cached 3 days per act and article, `cache_manager.EU_CASE_LAW_TTL`), non_supportata 200 (a
  well-formed CELEX that is not `3YYYY[RLD]NNNN`: a treaty such as `12012E/TXT` gave no row on 13 October
  2026 and an empty list would read as «no case law»; never queried, never cached), richiesta_non_valida
  400, fonte_non_raggiungibile 503 (`fonte: curia`; a timeout, a partial, malformed or unreadable answer:
  never an empty list, never cached), errore_interno 500 (a bug: a fixed body).
  CELLAR reifies a decision's citation of an act as an `owl:Axiom` (`owl:annotatedSource` the decision,
  `owl:annotatedTarget` the act, `annotation:fragment_cited_target` a literal such as `A06P1L1LB`); the
  fragment is matched `^A0?<n>($|[PL])`, so article 6 never finds `A60`. The list is not complete: the
  fragments arrive late for recent cases and are thin before 2021. Decisions of other types (a notice,
  an opinion under art. 218 TFEU) and of the Civil Service Tribunal (closed 2016) are left out.
  Only a judgment opens with `/fetch_decision`'s CGUE reader (it finds CELEX types CJ and TJ by case):
  an order or an Advocate General's opinion opens on EUR-Lex by its `celex` (decided 13 October 2026).
  Measured on 13 October 2026 for a regulation or a directive: 0.06 to 0.8 s, 35 to 114 decisions
  (5 to 25 KB with `identita`). Design: docs/superpowers/specs/2026-10-12-case-law-section-design.md
- `/search_corte_cost_massime` — the Corte costituzionale's massime that name an article (G-281):
  `{urn, pagina?, ruolo?}` (`urn` the article's `norma_data.urn`, read through `normalize_norm_urn`; a State
  act's article only; `ruolo` `norma` or `parametro` keeps the massime that name it in that role, each still
  with all its `ruoli`, and `totale` counts those, while `per_ruolo` counts both: the web asks
  `parametro` on the Costituzione and offers `norma`, G-376) → `esito` risultati (a page of 20, newest decision first: per massima its
  `numero`, `titolo`, `testo` verbatim, `ruoli` — `norma` when the article is a provision at issue,
  `parametro` when it is what one was measured against — and `pronuncia` with `identita`, `tipo`,
  dates and the Court's page; `totale`, `per_ruolo`, `fonte`, `attribuzione` «Massime: Corte
  costituzionale — dati aperti, CC BY-SA 3.0», `aggiornato_al`), richiesta_non_valida 400,
  fonte_non_raggiungibile 503 (`in_preparazione` while the first index is built: 25 s of waiting,
  then the build goes on in the background), errore_interno 500. The source is asked in bulk only:
  three bundles (about 24 MB), the closed ranges kept 30 days and the current one 24 hours, a
  failed refresh not retried for an hour, and the index on disk (about 110 MB, built in about 2 s)
  served meanwhile. The mapping (`reference_identity`) reads the codes by name through
  `codice_urn`, the State acts by type, number and date (a code cited by its enacting decree, the
  c.p.a. as d.lgs. 104/2010, lands in its annex, and so does an act whose text is its annex,
  `act_default_annex`: the TULPS as r.d. 773/1931, the legge fallimentare as r.d. 267/1942), and an ordinal suffix from
  `article_suffixes` (in quotes, in two words or with a note after it too); regional acts, statutes, treaties,
  the repealed codes, an ordinal it cannot read and the article of an annex or a tariff name nothing.
  Measured on 22 December 2026: 46,705 massime (1956 to 2026), 148,260 links to an article or an act,
  37,861 entries left unmapped; the first build, downloads included, 12 s. The index's file is named by its version (`INDEX_NAME`, raised when the
  mapping or the shape changes); a build removes the files of the other versions. The massime
  are not anchors (root rule 23 does not bind them yet). Routed by the ingress's `@legal` behind the
  login at the default price (1 point), forwarded by the local mode (`SOURCE_ROUTES`, `BODY_FIELDS`)
- `/fetch_measure` — one measure of an authority, or one of its documents: a Garante reference
  `{autorita: garante_privacy, numero, data | anno, docweb?}` (the register number, a string of
  digits, with its day or its year; a web document number beside it is the page read first), a
  CONSOB one `{autorita: consob, tipo: delibera | comunicazione | richiamo_attenzione, numero, data?,
  anno?}`, or a document with no number: `{autorita: garante_privacy, docweb}`, `{autorita: consob,
  pagina}` (a slug of the Bollettino, never an address). Unknown fields are refused, their names
  never repeated in the answer. → `esito`
  trovata 200 (`autorita`, `identita` or null, `attributi`: `titolo`, `data`, `tipologia`, `docweb`,
  `pagina`, `data_pubblicazione`; `testo: {testo}`; `intestazione` when the page has the portal's
  lines above the measure; `fonte: {nome, url}`), ambigua 200 (`candidati`), non_trovata 404
  (`motivo`: `inesistente`; `non_disponibile` for a document the portal does not show: it does
  not tell an unknown number from one published as a file; `non_verificabile` when the
  Bollettino's list was too long to read whole), fonte_non_raggiungibile 503 (`fonte`: the
  authority; a refusal, a closed gate, a timeout, a page the reader does not know),
  richiesta_non_valida 400 with `errori`, errore_interno 500 (a bug: a fixed body). A lookup costs
  at worst a search and up to four documents (Garante) or up to three pages of the Bollettino and the
  document (CONSOB); what was read is kept a day. Routed by the ingress's `@legal` behind the login,
  priced 2 points by the scrape gate, forwarded by the local mode (`SOURCE_ROUTES`, `BODY_FIELDS`);
  Vite's proxy is lexcraft-web's. Design:
  docs/superpowers/specs/2026-12-12-authorities-soft-law-design.md
- `/search_measures` — a page of an authority's own list, newest first: `{autorita, q?, tipo?, dal?,
  al?, pagina?}` (`q` at most 200 characters, sent to the source as typed: the Garante's portal
  reads a quoted phrase; `tipo` one of the answer's `tipi`: for the Garante a kind's id, none being
  the family of the measures, opinions and guidelines, `tutto` the whole portal; for CONSOB
  `delibere`, `comunicazioni`, …, none being the whole Bollettino; `dal` and `al` days `AAAA-MM-GG`:
  the document's own date for the Garante, the day of publication for CONSOB, as each site's
  search reads them; `pagina` 1 to 10) → `esito` risultati 200 (`totale`, `pagina`, `per_pagina`: 10
  for the Garante, 50 for CONSOB; `totale` absent when the list did not state it; `risultati`: for the Garante `{docweb, titolo, data, tipologia,
  argomenti, estratto, url}`, for CONSOB `{titolo, pagina, url, data, data_pubblicazione, identita}`,
  `identita` only where the title names a kind and a number; `tipi`), richiesta_non_valida 400,
  fonte_non_raggiungibile 503 (never an empty list), errore_interno 500. One request to the source,
  none to the documents listed; a page is kept an hour under a hash of the request. POST only, the
  words never logged. Routed by the ingress's `@legal` behind the login at the default price (1
  point), forwarded by the local mode, as `/fetch_measure`
- `/fetch_decision_pdf` — `{corte: cassazione, archivio, numero, anno}` → the court's original
  PDF of a decision as `application/pdf` bytes (an attachment), the ones a lookup cached or
  fetched once; `non_disponibile` 404, fonte_non_raggiungibile 503, richiesta_non_valida 400.
  Served only behind the login
- `GET /fetch_alias_catalog` — `act_names` (the names that name an act on their own, no bare
  type word: what «Analizza documento» looks for in the browser), the presets we ship plus the act names the
  resolver already understands. A GET, like `/fetch_massimario`; a POST answers 405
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
- `GET /massimario/volume/<id>/records` — internal (MERL-T's ingestion, PR 3 of the design; not
  routed by the ingress, not proxied by Vite): a volume's records in reading order and its parse
  report, `{volume, parser_version, built_at, source, report, records}`; 404 `volume_non_presente`,
  400, 503 as above. A record: `paragraph_key`, `ordine`, `anno`, `archivio`, `text`, `volume`,
  `parte`, `capitolo {id, nome, titolo, autori, materie}`, `sezione`, `url`, `fonte`, `norme` (URN as
  `normalize_norm_urn` writes it, `start`, `end`, `citazione`, `comma`, `articolo`), `decisioni` (`key`
  or null with `motivo_senza_identita`, the citation's fields, de-duplicated by key), `pieces` (the
  `[start, end]` of `split_for_vectors`, ≤ 2,000 characters)
- `GET /fetch_massimario?kind=index|capitolo|sezione&id=<n>` — internal (MERL-T): one element of the Massimario portal, raw; paced at ≥1.5 s; 429 when the portal's firewall refuses (a 403 or 429 from the portal, or its "Request Rejected" page); a 5xx or a timeout is retried a few times by the module, then 500.
- `POST /resolve_act_dates {"urns": [...]}` — internal (MERL-T): up to 20 year-only URNs (`urn:nir:stato:legge:1983;184`) → full URNs, through Normattiva's resolver; found dates cached a year. Only State acts of the nine kinds in
  `act_dates._TITLES` are resolved; any other URN, a page whose title is not that act's, a network failure and
  everything after the batch's first 120 s answer `null` for that act.
- `POST /parse_decision {"citazioni": [...]}` — internal (the server's `POST /api/dossiers/:id/decisions`;
  not routed by the ingress, not proxied by Vite): 1–10 decisions cited in words (at most 300
  characters each) → one reading each, in order: `{riferimento}` (what `/fetch_decision` takes),
  `{corte_non_supportata: "<court>"}` (a court recognised that LexCraft cannot read: the Consiglio di
  Stato's pareri, the Corte EDU, the Corte di giustizia tributaria) or `{non_riconosciuta: true}`.
  A measure of an authority is read first, by `authorities/citation.py`, and answered as
  `{provvedimento}`, the reference `/fetch_measure` takes («Garante privacy, provv. n. 112/2023»,
  «delibera Consob n. 23623»), which the server confirms with `/fetch_measure` and stores as a
  `provvedimento` item; the decisions' reader is unchanged and still names the Garante as a
  court it does not read, which only words the measures' reader refuses now reach («Garante privacy,
  provv. n. 112», with no year).
  The Consiglio di Stato, the C.G.A.R.S. and a TAR are read with the section, the family the words
  name (`tipo`) and, for a TAR, the seat or the region (a region with one seat gives its seat; a
  T.R.G.A. needs its seat): design 2026-10-12-administrative-courts §4.
  The Court of Justice and the General Court are read by their case («CGUE, C-634/21», a bare
  «T-612/17», «Corte giust., causa 26/62»: a case before 1989 only after the court's name): the case's letter names the court, whatever name precedes it.
  No request leaves. Anything else is a 400 `richiesta_non_valida`. Design:
  docs/superpowers/specs/2026-10-12-decisions-mcp-and-eu-courts-design.md §2.1
- `/export_pdf` — PDF via Playwright (rejects non-Normattiva URNs — SSRF guard). Without Playwright (the desktop
  app before the download, G-765) a 503 `{"esito": "componente_mancante", "componente": "chromium"}`. An
  undated URN is exported as the text in force today, `!vig=<today>` in Europe/Rome
  (`export_url`, G-355); a dated one or `@originale` as asked, and a day after today is a
  400, as for an article. The file is cached in `download/` under the act's authority, type,
  date, number, annex and version, each in its place joined by «_», which no part of a URN
  holds (`urn_to_filename`; until 21 October 2026 the number and the year alone, until 25
  October without the authority and with «:» and «;» read alike); a name over 150
  characters is a 400, never cut. The PDFs there older than two days are deleted on the
  six-hour sweep (`sweep_exported_pdfs`, top-level `.pdf` files only)
- `GET /health/detailed` — probes Normattiva, EUR-Lex's site and CELLAR **for
  real**, on the shared client, one request each and no browser. `services.eurlex` is
  `error` only when both EU hosts are down (the acts are read from either), and carries each
  one's own state: `eurlex` (`ok`, `challenge`, `error`) and `cellar` (`ok`, `error`: the
  GDPR's CELEX answers its 303). One result is cached
  for `HEALTH_DETAILED_TTL` seconds (120) behind an `asyncio.Lock`, so N
  concurrent cold callers run one probe; the body carries `cached` and the
  status stays 503 while a source fails. Never wire it to a tight loop

The update notes ride next to `article_text` in the same three handlers, for a Normattiva article
(`_page_extras_for`; an EU act has none of the keys): `note_aggiornamento` (the list, `[]` when the page has none,
null when the page cannot be read or the text is the AKN export's, which opens with «### » and holds its notes),
`note_non_lette` (true when some note, or the page, could not be read: «note di aggiornamento non lette: verificare
su Normattiva») and `note_nel_testo` (true when `article_text` already holds them: the codes, the AKN export). They
are read from the served page, today's when a later version was set aside.

From those notes, `illegittimita_costituzionale` (F2, 13/12; absent when no note declares anything):
`{intero, pronunce: [{nota, tipo, numero, anno, commi, parziale, diretta}]}`
(`normattiva_unconstitutional.py`). Normattiva serves an article the Court struck down as «in vigore»
(art. 559 c.p.). The reading is cautious, because a false `intero` tells a lawyer that a rule in force is
dead: a judgment on another provision (the law that amended the article) is `diretta: false` and in part;
`intero` only for a direct declaration with no paragraph and no words («nella parte in cui», «nel testo…»),
or when the paragraphs struck are exactly those counted in the text. Its failure costs nothing else.

So is `commi` (rifinitura R2, G-809; `comma_starts.py`; contract `conventions/contract/article-fields.json`):
`[{numero, inizio, inizio_proiezione, testo}]`, where each comma begins in `article_text`, in UTF-16 units and in
the anchors' projection (every `\n` removed), with the served characters found there. Each opening the act's AKN
index keeps is aligned, in order and at the start of a line, on `article_text`; the AKN text is never served
(rule 23). All or nothing: one comma that does not align, or a line printing a comma's number that is not a start,
and the field is absent, because a wrong comma number ends up in a citation. Only the text in force from the HTML
page, never a part, a dated or original version or an EU act; the index is read only if kept (`cached_act_index`),
a cold one is fetched apart (`warm_act_index`) and the next read carries the field. `numero` is the number the line
prints, the position when the article prints none, null for an unprinted comma among printed ones.

A refusal of one article that is not in the act (`code: article_not_in_act`, 404) carries beside `error` and
`code`, when the act's tree could be read, `last_article` (the last of the part looked in, «840-sexiesdecies») and
`nearest_article` (for an article with a Latin ordinal, its own number with no ordinal, else the same number with
the closest ordinal, T203; otherwise only an article a single slip away: a key pressed twice, two swapped, one
dropped, added or changed; `tools/article_hints.py`, collaudo C1). The tree is the one the existence check has just read.

So are, for an article Normattiva splits into parts (G-387), `parti` (`[{progressivo, commi_dal, commi_al, url}]`
ordered by `progressivo`, `[]` for an article listed whole, null when the page has no tree, cannot be read (a
dated request's page after a restart: no notice then, unlike the notes) or the text is the AKN export's, which holds
the whole article) and `testo_parziale` (true when the text is one part: the first, the one the
article's URN serves, or the part asked, whose `norma_data.parte` names it). A client says so: «testo
parziale: commi 1-100 di 1364 (diviso in 14 parti)», or «commi 701-800 di 1364» for part 8
(`normattiva_parts.partial_notice`). The page is read once for both (`_page_extras_for`), and one reader's failure
leaves the other's answer.

`validity` rides next to `article_text` in `/stream_article_text`,
`/fetch_article_text` and `/fetch_all_data` (Normattiva only; absent when the page
cannot be read): `{state, valid_from, valid_to, version_number, act_updated,
request_in_window}`, dates in ISO form. It is the source's own statement of which
version came back; `norma_data.data_versione` is only the date the caller sent (except for
`upcoming: true`, below, where it is the later text's first day). A
`version_date` after today (Europe/Rome) is a 400 — Normattiva would answer with the
current text and say nothing — and so is one that cannot be read as a date, and one with
`version: "originale"` (a date asks for the text in force that day, G-353; mcp-legal-it refuses the pair too).

A date always asks for the text in force on that day, with or without «vigente» (owner,
G-353; a request pairing it with «originale» is refused, above, and inside the API the date
still wins: `append_version_info` writes `!vig=<day>`, and the AKN
fallback reads the export at that day, never the original from today's). A request
with no date is the text in force: Normattiva answers it with its latest version, also
one not in force yet (art. 3 d.P.R. 131/1986 on 21 October 2026: repealed from 1
January 2027). When the page's window starts after today (`starts_after_today`), the
handlers read the article at today (`!vig=<today>`) and serve that text, its `url` and
its `validity`, with the later version in `upcoming` (owner, G-355;
`NormaController._document_in_force`): `{change: "abrogated" | "amended" | "inserted",
valid_from, version_number}`, absent otherwise, with `versions_between: n` when the version
numbers show `n` other versions not in force yet before it: Normattiva's undated page is the
latest version and a date after today answers today's text, so those cannot be read, and a
request for a day they cover says so («Non so dire quale versione … sia in vigore il …»). `norma_data` stays the request's (no
date), so the key notes and highlights are stored under does not move. When nothing is
in force today (today's page is `not_yet`: an article inserted from a later day) the
later text is served as before, with `upcoming.change` `"inserted"` and `not_in_force:
true` (G-358): it is the text that will come into force, so the request's key stays. The
first page stands as before, its `validity` saying when it starts, when today's cannot
be read or itself starts after today. The later text of an article can be asked for
explicitly with `upcoming: true` (G-357; alone, or with a `version_date` after today, which
is otherwise a 400): the undated page, always with `not_in_force: true`, `upcoming`
describing it (`change` `null` when today's page cannot be read, since an amendment then
cannot be told from an insertion), its `validity` with `request_in_window: true`, and
`norma_data` dated to the day it comes into force (`versione: "vigente"`, `data_versione:
valid_from`; `norma_data.urn` stays the undated page's, as `url`), so it reads as a text at
a day, never as the text in force. None published, none in force on the day named, or a
page that cannot be read is the article's error, in a 200 like any other («Nessuna
versione non ancora in vigore …», «… entra in vigore il …», «Non riesco a leggere la
vigenza …»). `upcoming` with «originale», or with a day up to today, is a 400. A web that
reopens a saved text dated after today must send `upcoming: true` with it, and must not
cache the answer under the key of an undated request. The text comes from
the scraper's memory and the page from the persistent cache, which can expire first after a restart: for an undated request whose
page has left the cache it is read once more, so a later version is never served
unrecognised (and a watched norm does not flip between two texts).

Root `app.py` maps failures through `_error_response`, so the status now carries
meaning: `ValidationError` → 400 (missing `act_type`/`article`, malformed article
input), `ResourceNotFoundError` → 404 (the article is not in the act; a request whose ranges
find no article in the act's index and that names nothing else), `RateLimitExceededError` → 429, `IndexUnavailableError` → 503 (a
range, or a whole act, whose index `get_tree` could not read answers
«Non riesco a leggere ora l'indice di quest'atto, quindi non posso aprire gli artt. 1-5: …»;
`parse_article_input` returns its error dict with a `kind`, turned into the exception by
`article_input_error`; until 13 October 2026 `get_tree`'s failure, a message and 0, was read as a
list of characters and an EU range came back empty with no error), everything else 500, except `/fetch_decision`,
whose handler answers every failure with `esito` and never with the exception's text.
The body is `{"error": <message>, "code": <code>}` (T172): each class of `exceptions.py` names its code —
`bad_request`, `not_found`, `rate_limited`, `index_unavailable`, and `article_not_in_act`
(`ArticleNotInActError`, a `ResourceNotFoundError`: no asked article is in the act or in the part named) —
and an exception of no `VisuaLexError` class is `internal_error`. The web words its notice from the code (what
happened, why, what to do), never from the status alone; the message stays as it was, which the server's
`resolveReference.ts` reads («non presente»).
What the handler does not write is not its own, on that route too: the per-IP rate
limit's 429 `{"error": …}`, the login gate's 401/429 through the ingress, and the
framework's own 405, 408 and 413 pages.
Before, every failure was a 500 — and `stream_article_text` raised through to
Quart and answered an HTML error page instead of NDJSON.

```json
{
  "act_type": "codice civile",
  "date": "1990-08-07",         // optional
  "act_number": "241",           // optional
  "article": "2043",             // required: single, list "1,2", or range "3-5"
  "version": "vigente",          // optional: "vigente" | "originale"
  "version_date": "2024-01-15",  // optional
  "annex": "A",                  // optional (allegato)
  "celex_consolidated": "02002L0058-20091219"  // optional, EU acts only: serve this consolidated version
}
```

Request fields are `act_type/act_number/date`; the `norma_data` in responses uses
`tipo_atto/numero_atto/data`. The mismatch is real — map, don't assume.

## Date System

Two complementary paths, chosen by whether you need speed or truth.

**Backend** (`services/visualex/visualex_api/tools/urngenerator.py`):
- `complete_date_or_parse(date, act_type, act_number)` — **sync, approximate**.
  Year-only dates become `YYYY-01-01`. Used by `generate_urn` so URN generation
  never blocks on a lookup (the source convention's PR 3b is to stop writing it).
- `complete_request_date(act_type, date, act_number)` — **async**, the date a
  request names, as `create_norma_visitata_from_data` (both servers) builds the
  `Norma` with it. A year with a number goes to `act_dates.complete_year`: one
  request to Normattiva's resolver, the date read from the act's own title only
  when its type, year and number are the ones asked (cached a year). When the act
  cannot be told for certain (a kind outside `act_dates._TITLES`, a number that is
  not digits, another act's page, a failure, past `LOOKUP_BUDGET` = 15 s) the year
  stands: never another act's date. A full date is read into ISO for `legge`,
  `decreto legge`, `decreto legislativo`, `d.p.r.` and `regio decreto` (a malformed
  one is a 400) and passed on as given for the others.
- Until 9 October 2026 the year was completed by `complete_date`, which typed the
  act into the portal's search with Playwright and took the first hit without
  reading it: d.lgs. 231/2001 came back dated 2025-12-31, another act's day, and a
  failed lookup was a 500. A norm saved from that answer (a tab, a dossier item, a
  quick norm, a watched norm, an environment, a share link) keeps the wrong full
  date and sends it back, which skips the lookup; the date is also part of
  `buildItemKey`, so correcting it would orphan the notes made on it.

**Frontend** (`apps/web/app/src/utils/dateUtils.ts`):
- `parseItalianDate(dateStr)` — parses while preserving the original precision.
- `formatDateItalianLong(date)` — "7 agosto 1990". Use this for every displayed
  date; never `toLocaleDateString()`.

**The principle**: synthetic `YYYY-01-01` exists for URNs only. The UI shows the
precision the backend actually has — a year-only entry displays as a year, and
that is correct, not a bug to normalise away.

If date completion feels slow, you are probably calling `complete_request_date`
in a loop: each act it cannot find costs a request (a miss is not cached).

## Scraping Architecture

1. **Routing**: `NormaController.get_scraper_for_norma()` picks the source —
   EUR-Lex for TUE/TFUE/CDFUE/Regolamento UE/Direttiva UE, Normattiva for Italian
   state law.
   EU acts come from the Official Journal page (fetched from CELLAR, else from EUR-Lex:
   `eurlex_fetch`) unless the request names a
   `celex_consolidated` (sector-0 CELEX, `02002L0058-20091219`): then the
   tree, rubriche and article text are read from that consolidated page,
   whose markup is different (`title-article-norm`, `modref` markers) and
   handled by its own branch in `eurlex_scraper.py` / `treextractor.py`.
   Consolidated texts carry no preamble — recitals always come from the OJ
   page of the base act.
2. **Parallel fetching** via `asyncio.gather()`.
3. **Streaming**: `/stream_article_text` uses a Quart `Response` generator.
4. **Browsers**: always through the `PlaywrightManager` singleton.

Scrapers parse third-party HTML. When one breaks, the site changed — expect to
update selectors, not logic.

### Async rules (Python)

Every scraper method is async (`get_document()`, `get_info()`). Quart routes are
async by default. Never block the loop: wrap blocking I/O in
`asyncio.to_thread()`. Playwright is async throughout — `WebDriverManager` is a
deprecated alias of `PlaywrightManager`; Selenium is gone.

Errors use the hierarchy in `services/visualex/visualex_api/tools/exceptions.py`
(`ValidationError`, `ResourceNotFoundError`, `RateLimitExceededError`), surfaced
by `NormaController.handle_error()`. Logging is structlog.

### What the log holds

The route, the outcome and counts. Never what a request asked for (G-621, G-678): the norm someone
reads, the decision they open and the words they search say what a lawyer is working on.

- **Never, at any level:** a request's body as it came, or a text (an article's, a decision's, a
  document's). A body can hold what the client should not have sent: until December 2026 the web
  sent the label of the place a search landed in, which is a dossier's, a practice's or a dropped
  file's name, and `app.py` wrote the whole body at INFO.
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

## Shared utilities — check before writing a new one

Duplicating any of these is a defect, not a shortcut.

**Python**: `urngenerator.py` (URNs) · `sources.py` (identity and citation of a source) · `text_op.py` (text parsing + dates) ·
`treextractor.py` (trees) · `PlaywrightManager` (browsers) ·
`article_suffixes.py` (the ordinal suffix table).

## Common Patterns

**New scraper** — add the class in `services/`, implement async
`get_document(normavisitata) -> Tuple[str, str]`, register the act type in
`NormaController.get_scraper_for_norma()`, extend `tools/map.py` if needed.

**New API endpoint** — route in `NormaController.setup_routes()`, async handler,
`await request.get_json()`, return `jsonify()`, log with structlog.

**Playwright work** —

```python
from visualex_api.tools.sys_op import get_playwright_manager

manager = get_playwright_manager()
browser = await manager.get_browser()
page = await browser.new_page()
# ... work
await page.close()
```

The manager owns the lifecycle; don't tear browsers down yourself.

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

## Critical Files

Breaking one of these breaks the product. Read before editing.

**Python** — `services/visualex/app.py` (controller) · `tools/norma.py` (models) ·
`tools/text_op.py` (parsing + dates) · `tools/sys_op.py` (browser pool) ·
`services/*_scraper.py` (fragile HTML parsers).

## Gotchas

1. **Scraper fragility** — every scraper depends on third-party HTML. Breakage
   means the site changed.
2. **Async context** — never block the Python event loop; wrap blocking calls in
   `asyncio.to_thread()`. The cold parses of a Normattiva page are in a thread: an article's text
   (`estrai_da_html` → `estrai_testo`) and an act's tree (`parse_normattiva_tree`); a code's
   page held the loop up to 279 ms before (21 ms now, T133).
3. **Rate limiting** — per-IP, configured in `config.py`; 429 when exceeded.
4. **Playwright** — needed for PDF export (`playwright install chromium`);
   always via `PlaywrightManager`. Date completion no longer uses it.
5. **Dates** — sync for URNs (approximate), `complete_request_date` for the
   norm a request names (the act's own date, or its year); never render a
   synthetic `YYYY-01-01`. See Date System.
6. **CORS/proxy** — the Vite dev server proxies to the Python API; check
   `vite.config.ts`. `ALLOWED_ORIGINS` unset means localhost only.
7. **Annex handling** — codici carry a default annex in the URN; see
   `create_norma_visitata_from_data()`.
8. **Selenium is gone** — Playwright only.
9. **Article id formatting (`-bis` / `-ter`)** — the tree API and the scraper
   disagree (`"1-bis"` vs `"1 bis"`). Server-side both are now canonicalised
   through `normalize_article_key` (`services/akn_parser.py`), which reads the
   ordinal from `tools/article_suffixes.py` and falls back to "any alphabetic
   tail" for anything that table does not list — Normattiva goes well past
   `decies` ("2409 octiesdecies" c.c.). On the frontend the tolerant
   `findArticleByNormalizedId` is still required: a naive `===` silently misses
   and falls back to the first article. Always use it, then canonicalise with
   `getUniqueArticleId(match)` before storing in state. The accepted forms now
   include the dotted sub-number (`270-bis.1`, `171-octies.1`), the slash
   (`314/2`) and multi-token ordinals (`135-sex-decies`), on both the server
   normaliser and the archive (`tools/archivio-normativo/archivio_normativo/hierarchy.py`).
   `parse_article_input` also takes a table suffix joined to its number, as
   Normattiva's URNs spell it (`615bis` → `615-bis`); a joined word outside the
   table (`5a`) is still refused.
24. **A missing article gets you a different one.** Normattiva answers a request
    for a nonexistent article with the act's Art. 1 and HTTP 200. The existence
    check in `create_norma_visitata_from_data` is what turns that into a 404
    ("Articolo N non presente in …", through `_error_response`); it fails open,
    so a Normattiva outage is never reported as "does not exist". A range where
    *some* articles exist keeps those and drops the rest. Normattiva numbers an
    act's annexes by position, not as the act names them (the c.p.a. is «Allegato 1»
    of d.lgs. 104/2010 and annex 2 on Normattiva), and that number stays the identity
    (owner, 11 October 2026); so when an annex the caller named does not hold the
    article, the refusal names the annex it looked in and adds where the article is
    («Articolo 29 non presente nell'allegato 1 di …: su Normattiva l'art. 29 si trova
    nell'allegato 2»), from the tree just read (`_where_else_in_tree`). Never for a
    code's default annex: another annex of a code is another code. Every code in
    `NORMATTIVA_URN_CODICI` whose URN ends in `:N` is bound to that annex (the c.c. and
    the c.p.a. at 2, the c.p., the c.p.c., the cod. nav. and the others at 1; since
    G-350 also the codice del turismo, the disp. att. c.p.p., the reg. navigazione and
    the codici penali militari), so an article missing there is «non presente» in the
    code, with no hint: the preleggi are annex 1 of the c.c.'s decree, their own row.
    The one exception is a row of the table that names more than one code (`CODE_ROWS_OF_SEVERAL_CODES` in
    `map.py`, read by `create_norma_visitata_from_data`): its other annex is the other
    code of the same row (the war code is annex 2 of r.d. 303/1941), so the refusal
    names the default annex and says where the article is. A request that asks
    for the dispositivo explicitly (`annex: ""`) is checked against the dispositivo alone,
    and its refusal reads «non presente nel testo di …» with the same hint: before, an
    article found only in an annex passed and came back as the act's art. 1.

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

31. **The window a page states is the only statement of which version came back.**
    `NormaVisitata.data_versione` is the date the caller *sent*, echoed (a request for the
    later text, `upcoming: true`, answers its first day instead). Normattiva
    answers a date after today with the current text and no sign (hence
    `reject_future_version_date`), and a date before an article existed with a page
    whose text reads "NON ANCORA ESISTENTE O VIGENTE". Read the window from the page
    (`normattiva_validity.py`), never from the request, and say nothing when the page
    cannot be read. A closed window is `historical` only when its last day is before
    today (Europe/Rome): a window ending today or later is the text in force, `current`
    with `valid_to` as stated, and `request_in_window` still judges the request against it.
    A repealed article keeps its update notes and their markers on the page and they are
    not its text (art. 183-bis c.p.c.): `abrogated` does not require an empty body. The
    whole-article and whole-act notices ("ARTICOLO ABROGATO", "PROVVEDIMENTO ABROGATO") are
    recognised by their words in any `ins-akn`: the portal does not always give them the
    `art_abrogato-akn` class (art. 155-ter c.c., every article of a repealed act).
    The window says which text was in force, not which discipline
    governs a fact: transitional provisions and retroactive rules are not on the page.
    `version` is read stripped and lower-cased wherever it is read
    (`is_historical_request`, `append_version_info`): a spelling read as a past
    text must also build the URN of the past text, or the text in force goes out
    labelled as a past one.
    `tests/test_normattiva_validity_live.py` (`-m live`) re-checks the extraction
    against the portal.

33. **A decision found is not a text found.** Italgiure answers many decisions with its own
    notice in place of the text, while personal data are being removed (counted on
    2026-10-04, archive-wide): "La sentenza richiesta è in fase di oscuramento" (10,789
    civil and 32,898 penal records), "in fase di valutazione oscuramento" (21,168 civil and
    17,175 penal), and rarely a stub such as "Oscuramento disposto Numero registro generale
    …" (85 characters). The rule is «at most 300 characters and mentions oscuramento»: such
    a text is never the court's. `decisions/italgiure.py` returns the decision with
    `testo == {}` and `testo_assente` `"oscuramento"`, `"valutazione_oscuramento"` or, for
    the stub, none, which travels in `attributi` and through the caches: the decision's tab reads why
    from it. A record with neither a text nor a notice (a missing `ocr`, a renamed field)
    comes back with `testo == {}`, no `testo_assente` and a logged warning: never present it
    as the source's anonymisation. The resolver keeps a decision without its text 24 hours
    (`decisions_pending`), never 30 days, and adds the notice `testo_non_disponibile`; one read
    from the archive's field instead of the PDF is kept the same way. Never
    pass a notice on as `motivazione`: the decision's tab would show it as the court's reasons and a
    note could anchor to it (the first reader did, with the second notice and the stub, and
    the caches kept them 30 days). The decision caches hold whole texts, with whatever
    personal data the source left: `sweep_decision_caches` deletes their expired entries at
    start and every six hours, since the filesystem cache deletes one only when its key is
    read again.
    The Cassazione's text is read from the court's original PDF (`decisions/pdf_text.py`, then
    `italgiure.py`). What comes before the first heading of the reasoning («FATTI DI CAUSA»,
    «RILEVATO CHE», «RAGIONI DELLA DECISIONE»…, letters compared without spaces) is the
    `epigrafe`, as for the Consiglio di Stato and the Corte costituzionale, when it holds the
    court's words («REPUBBLICA ITALIANA», «ha pronunciato», «SENTENZA»…); the cut falls at a
    paragraph boundary, so the projection is the same (F12, 13/12; 19 of 19 cached PDFs, 17
    split; of the other two, one has no heading before its reasoning, one reads as four paragraphs). The field's text is not split: its cut would fall on a space the projection keeps.
    The PDF costs one more request per decision found, with a budget of its own (one try, 8 s,
    parse 6 s, the whole step 15 s of the resolver's 25) so a slow PDF falls back instead of
    failing the lookup. The PDF is refused when its filename or its first-page header names
    another decision (a filename without tags or a PDF without a header is accepted; a damaged
    PDF is never accepted); it must also be at least 70% of the field's length and share 10 of
    the field's first 20 words with its first 250 (`_plausible`). Otherwise (no filename, a PDF
    that cannot be fetched or parsed, or one that fails these checks) the field's text
    stands, `testo_origine` is `"archivio"`, a warning logs the reason, and the resolver adds the
    notice `testo_da_archivio` and keeps the decision 24 hours in `decisions_pending`, so the PDF
    is tried again soon; a text from the PDF is kept 30 days and its bytes under `decisions_pdf`
    (30 days). A suggestion (the penal next year) reads the record only and keeps nothing. The
    field's text is one line (45 of 45 sampled texts): `paragraphs` inserts blank lines
    before the headings, «P.Q.M.» and the numbered points and changes nothing else (a combined
    heading, «RITENUTO IN FATTO E CONSIDERATO IN DIRITTO», stays one; a point keeps the words
    it opens, so there is no break between «3.» and a «P.Q.M.» right after it), and line
    breaks are invisible to anchors (root rule 23), so a note never moves when the rule is
    refined. Italgiure's `ocr` already ends with the dispositivo that `ocrdis` repeats (36 of
    the 36 sampled texts that have one): `split_dispositivo` cuts it off, so a decision reads
    it once. The Corte costituzionale's open data break lines two ways, and `line_paragraphs`
    turns a line break into a paragraph break unless it is a typewriter wrap of at most 80
    characters (the texts before about 2001): the page draws a paragraph only between blank
    lines, so without it a block is one paragraph. Both add line breaks and nothing else.
    Whatever changes the shape of what a reader returns must raise the version in its cache
    key (`italgiure:v4:…`, `corte_cost:v3:…`, `curia:v1:…`, one answer per case: the list of its
    judgments; `ga:v2:…`, a measure's text by its key, and `ga:v1:search:…`, what a seat lists for a
    number and year, kept a day), or the entries cached before are served for up to 30 days. The `v2` keys (`v3` for the Cassazione since the PDF, 2026-10-05; `v4`: carriage returns normalised, 7 October) cover the readers of Tasks 7a to 7c, none of which had shipped,
    so Task 7c raised no version of its own.
    The Corte costituzionale's epigrafe opens with the court's head (`corte_cost.with_head`, the one
    change of characters the freeze has allowed, the owner's order of 13 December 2026, key `v3`): the
    record's `collegio` field, which the reader used to drop (22,449 of 22,450 records have it), after
    «LA CORTE COSTITUZIONALE», and «SENTENZA» or «ORDINANZA» after «ha pronunciato la seguente»; those
    two formulas are in no field of the open data, so they are ours, kept in `_COURT` and `_KIND_WORD`.
    A record with no `collegio` is left as it was.
    The characters of a decision's text are to be frozen like an article's (root rule 23): the readers
    may add or move `\n` and move a boundary between blocks, never change another character, and a
    cache version bump is for shape only. `tests/test_decisions_text_frozen.py` (synthetic PDFs
    and records in CI; real ones in the `_local` twin) pins the projection (blocks stripped,
    concatenated, `\n` removed) as a SHA-256 and a length in `fixtures/decisions/frozen_projections.json`.
    The CGUE reader is in it too (`curia_synthetic_*`, documents written for the test; real
    judgments as `private/curia_<CELEX>.xhtml` or `.html` in the `_local` twin). It keeps the source's
    characters, U+2011 included; it drops the footnote calls and the procedure-language note (which
    becomes `lingua_processuale`; any other footnote stays, at the end), the former format's keywords
    and summary, and the General Court's closing index. `tests/test_decisions_curia_live.py` (`-m live`) re-reads three real judgments.
    The administrative courts' reader is in it too (`ga_synthetic_page`; real pages as
    `private/ga_<key>.html` in the `_local` twin). Since November 2026 the portal serves, at the
    document link, a page rendered from the court's XML by its stylesheet (`<body class="corpo">`
    opening with the measure's register number; a page of that style without it is
    `fonte_non_raggiungibile`), and its text is not the XML's (a heading word replaced about 90
    characters in, the panel and the object moved, the secretary's name dropped, words added). The
    owner chose the page as the text (G-650, 28 November 2026); the notes stored on the XML's
    projection are listed apart as not found. The golden only grew (G-656): the real pages' keys end
    in `_pagina`, and `ga_synthetic_document` and `consiglio_di_stato_sent_2270_2019` stay as the
    record of the former XML's projection, read by no case. The page's body is read in order, one line per
    paragraph, cell or `<br>` run; ASCII whitespace runs become one space, each line is stripped at
    its edges (non-breaking spaces too, as `str.strip` does), nothing else changes (the stylesheet's
    own words stay); the head and comments are not text. The former XML, if it comes back, gives the
    day only, and the texts cached from it (`ga:v1:…`) are not served: the key is `ga:v2:…`. Its
    search never drops a result row in silence: a row it cannot read, fewer rows than the portal's count, a
    seat the form does not offer or an answer for another seat is `fonte_non_raggiungibile`.
    The ECtHR reader is in it too (`hudoc_synthetic_fr`, the layout until about 2019, and
    `hudoc_synthetic_en`, the one since; real bodies as `private/hudoc_<number>_<year>_<day>_<en|fr>.html`
    in the `_local` twin, keys `corte_edu_…`). A body is HTML converted from the Court's Word file: each
    block-level element that holds words (a `<p>`, a list item, a cell) is a paragraph, a `<br>` a line, a
    line feed of the markup a space; ASCII whitespace runs become one space and a line is stripped at its
    edges; `<style>`, comments and the `<script>` the site's delivery network appends are not text. The list
    of block-level elements (`_BLOCK`) is frozen with the characters: a line is stripped at its edges, so an
    element that started breaking a line would drop the space beside it. The one thing the reader writes
    that the bytes do not hold is the number of an ordered list's item («3.», «c.», «iii.» and a space), as
    a browser draws it from `type`, `start`, `reversed` and an item's own `value` and `type`, since a
    separate opinion is cited by it; an item with no words of its own is its number alone; a bullet is not
    written. CSS is not applied (a heading typed in mixed case and shown in capitals keeps its letters). A
    body with no «JUDGMENT» or «ARRÊT» on its cover is refused. A citation with no court is the Court's
    only when it opens with a case against a State (`edu_states.py`) and holds «ric. n.». The cache keys are `hudoc:v1:list:…` (what an
    application lists, a day) and `hudoc:v1:<key>` (the judgment with its text).
    The freeze binds now that notes and highlights on decisions are stored (PR 4): a change to a
    reader that moves the projection's hash is a bug in the reader, never a reason to re-record the
    golden. The web app reads the same projection (`decisionProjection` in
    `apps/web/app/src/utils/decisionRender.ts`) and its `decisionRender.test.ts` checks the rendered
    text against it.
