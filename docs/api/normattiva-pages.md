# Reading Normattiva: pages, fragments, trees, the AKN export, notes, parts (`services/visualex`)

## Articles read from fragments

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

## An article read again when its text lacks words

`NormattivaScraper.estrai_testo` checks the text it extracted against the page (`normattiva_completeness.missing_text`,
`docs/api/article-answers.md`, «Parts and partial text»). When a comma, words of one, or the rubrica are missing it reads the page
once more: without the links that cross a block (`untangle_links`: Normattiva opens an `<a>` before a `<div>` and closes
it inside, and `html.parser` closes the whole body there; art. 420 c.p.p., art. 452-quaterdecies c.p.) and with the block
before the commi (`article-pre-comma-text-akn`, where a rewritten first comma sits, art. 533 c.p.p., or the rubrica of an article with no heading, art. 280 c.p.p.: it
takes the heading's place, on one line). The second text is
served only when it lacks nothing; otherwise the first stands and the answer says it is incomplete. So a text that was
whole never changes (rule 23): of the 6,353 articles of the five codes and the Constitution, 99 changed (16 lacked words, 83 of the
c.p.p. their rubrica) and 6,254 are the same to the character. The stored page is raw,
so a cached page needs no cleaning: its text is read anew.

## The page is parsed from the article's box on

`_extract` parses the page from `div.bodyTesto` to its end, without the act's index before it (`normattiva_cut.article_soup`, G-894;
the box is at the end of the page, so what follows it stays). The cut is used only when the box is provably the one the
whole page gives (rule 23), and any doubt parses the whole page as before: markup before the box outside a strict grammar
(`_HEAD`: an open comment, script or `pre`, an unquoted attribute, a broken `&#`), an `ins-akn` before the
box (the codes' extractor looks above it), two boxes, an
opening that is not the box BeautifulSoup finds, or a closing tag in the box
that nothing in it opened (art. 524 c.p.: such a tag closes the box from outside). A page with less than 10,000 characters
before the box (a fragment, a part) is not cut. On the 23 pages of codes at hand (median 1.6 MB) the extraction went from 194
ms to 19 and all that is read from the page from 200 to 53; on ordinary acts from 12 to 6 and from 28 to 19 (Python 3.12, medians).

Who reads what, so a new reader knows: the validity and the notes already parse from the box on, by themselves; the window, the
version number, the act's update date, the parts, the declared article and the fragment addresses are regular expressions on the
whole page; the completeness check walks the box alone. **The act's tree needs the whole parse**
(`treextractor`, about 0.2 s for a code): the first article of an act whose tree is not cached still pays it once.

For a code, the extraction parses a whole page when the page kept is a whole one or a whole one is asked: the first article
of an act with no session open (a session lasts 15 minutes at most), a past text, a stored whole page read again after a restart or
a day. An article read from its fragment, or already in memory, parses none.

A change of the portal's template outside the grammar costs the saving, not the text. The log says so: a large page that is
not cut writes «Large page not cut, parsed whole» with a `reason` (`no_box`, `two_boxes`, `head`, `closing_tag`, `not_the_box`).
Of 192 large saved pages with a box 3 do, for `closing_tag`; many, or `head`, mean a new template. A new Python or BeautifulSoup needs that file green: the grammar holds what every supported `html.parser` reads alike.

## The page is the article asked for, or nothing is served

- `normattiva_identity.py` — Normattiva answers HTTP 200 with another article for an address it does
  not resolve: «~art154.5» (TUF) opens art. 154, or the article the session read last, and the whole
  pages asked afterwards in that session come back as art. 1. Until 24 December 2026 that text was
  answered and kept as the article asked for (163 articles of the TUB and 101 of the TUF in one slow
  reading, after five dotted articles in a row had paused the fragments). `another_article` compares
  the number the page declares in its template comment (`<p> descrizione: 187 bis</p>`) with the one
  asked, never the article's words, which may open by citing another article. Every path asks it:
  whole page, fragment, part, a date, the original, and the page `_tree_from_article_page` keeps
- **A stored page is checked when it is read** (`NormattivaScraper._stored_page`): another article's is
  deleted and read again, so every cache mends itself as it is used, the desktop app's included
- A wrong page is asked once more in a new session; then, for the text in force, the fragment is read
  from the index that page carries (the dotted articles have no other way); then
  `WrongArticleError` (503, `wrong_article`), whose message carries the link. A past text of a dotted
  article whose address is not resolved is that error: the index links the current version only
- A page that declares no number (an act with no articles) is not judged
- The comment also says which text of the act it is (`flagTipoArticolo`): an annex's article (`;262:2~art1`)
  answered with the act's own of the same number is another article too. Not the reverse
- Only the session the wrong page was read in is left (`_read_in`), and it is retired, not closed
  (`ActSessions.retire`, five minutes): `/fetch_article_text` reads its articles together, and closing
  a session under another reader refused right articles. Past
  texts are read in the shared session, whose Normattiva cookies are dropped instead (`forget_cookies`)

## The Akoma Ntoso export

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

## The update notes

- `normattiva_notes.py` — the update notes («AGGIORNAMENTO (N)», `div.art_aggiornamento-akn`) of a
  Normattiva article page (G-386), read like `normattiva_validity` from the page the scraper keeps in its
  persistent cache: no request, `article_text` never touched (root rule 23). The comma formats' extractor leaves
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

## The parts of a split article

- `normattiva_parts.py` — the parts of an article Normattiva splits (G-387): art. 1 l. 296/2006 is 14 entries
  of the page's tree, «1 (commi 1-100)» … «1 (commi 1301-1364)», linked with `art.progressivo=k`, and its URN
  serves the first only (comma 773 is in part 8). Read from the tree of the cached page, like the notes: no
  request, the text untouched; only the entries labelled «<article> (commi a-b)» count (the tree lists an
  article's earlier versions split the same way, «agg.149 (commi 1-100)»), the article compared by
  `comparable_article_key`. A part is `{progressivo, commi_dal, commi_al, url}` (mcp-legal-it 3.0.x's shape;
  `url` is the part's `caricaArticolo` page, which opens only in the article page's session). It also names a
  part from a request (`normalize_range`, `normalize_comma`, `range_holding`) and keys its page
  (`part_cache_key`: «<URN>#commi701-800»)

## A part as an entry of its own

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

## The article trees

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

- `/fetch_tree`, `/fetch_rubriche` and `/fetch_act_fingerprints` take the address the service gave with the act, and only its
  shapes (`sources.is_act_address`: a URN on Normattiva's resolver; an ELI or a CELEX on EUR-Lex). Any other, even of an allowed
  host, is asked of nobody: a 400 from the first, the answer of an act with no export from the others
- The browser opens the page of an act and no other (`eurlex_fetch.fetch_with_playwright`), and an EU act's number and year are
  digits (`EurlexScraper.get_uri`): they come from the caller, and `/fetch_article_text` is read without signing in

## `/fetch_tree`

- `/fetch_tree` — article tree for a complete URN. An article Normattiva splits into parts is one
  article with its parts: «1 (commi 1-100)» … «1 (commi 1301-1364)» are entries `{numero: "1", parte,
  commi, label}`, the first with `parte: null` (the article), each other with its range («101-200»),
  the article's URL for all; `count` and the annex's `article_numbers` count the article once. The
  persistent keys carry `|parts`

## `/fetch_rubriche`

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

## `/fetch_act_fingerprints`

- `/fetch_act_fingerprints` — `{urn}` → a sha256 per article of the act's
  AKN text plus, for the codici, the FRBRWork date of each article (the day
  its current text came into force). `urn` is the act's full URL as
  `norma_data.url` gives it (`https://www.normattiva.it/uri-res/N2Ls?urn:nir:…`),
  not a bare `urn:nir:` string; an article suffix (`~art2`) is stripped. A
  change detector, never the text: a client refetches only the articles
  whose hash moved. `available: false` with empty maps when there is no AKN
  index, or an index without fingerprints — the caller must then refetch
  everything, not conclude nothing changed. When Normattiva refused us (403, 429) that
  answer also carries `code: source_refused` and `retry_at`, as a 503 does: not to be asked before

## A missing article gets you a different one (gotcha 24)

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
