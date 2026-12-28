# Measures of the independent authorities: Garante privacy and CONSOB (`services/visualex`)

## The modules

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

## The gate and the addresses

- **The gate** (`SiteGate`): one request at a time to each site, at least a second after the last
  one to the Garante's and three to consob.it (its `robots.txt`: `Crawl-delay: 3`), each sent once
  (`max_retries=0`: a timeout is not retried either). A refusal pauses the request or the site as for
  every source (`services/source_pause.py`, `fetching.md`); the client's own 403 for an address the
  egress list does not hold is not the site's and pauses nothing. A **200 that is a firewall's check for a
  robot** (one packed script and no word, seen on the Garante's site on 28 December 2026: `is_bot_check`)
  counts as a refusal of the whole site: the same ten minutes, the same `riprova_alle`, and nothing more is
  asked, not even the home page. It is never answered nor worked around. Never send
  these sites a request outside the gate, and never lower its intervals.
- **A page's address is never built.** CONSOB publishes `/-/delibera-n.-23257` and
  `/-/delibera-n-23623`; the dotted form of the second is a 404. A document is opened only at the
  address a search result gave (`page_of`: https, `www.consob.it`, under `/web/area-pubblica/-/`,

## Identity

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
  document number and its title's day, or, when the title bears none, the day of its line in the
  deliberations' register («Registro delle deliberazioni»: its number is never read, it could be
  another measure's in the measures' register) (key `garante_privacy:docweb:1712680`), a CONSOB document
  with no number by its page and what it is (`genere`, from the start of its title, a closed
  list: avviso, orientamenti, comunicazione_congiunta, documento), the day from the list or its
  title (key `consob:pagina:<page>`). One that bears no day (an FAQ) has no identity: read, never
  stored.

## Looking one up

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
  Two pages may bear one register line: the page a request names comes before any other. Every page
  opened is remembered by the number and the year of its own line, at least as long as its copy
  (`pages_key`), so the number alone finds it even when the portal's search does not list it, and
  says `ambigua` when the pages opened and those the search finds are two.

## The text

- **The text** (root rule 23): blocks between block-level boundaries, a `<br>` a line end, the
  markup's ASCII whitespace one space, each line stripped at its edges, nothing else changed
  (the non-breaking spaces inside a line stay). A Garante measure's text begins at its register
  line: the lines above it are the portal's (links to press releases, which grow over time, the
  web document number, the title) and are served apart as `intestazione`, outside the
  projection, or every mark would move the day a link is added. Where a text begins is looked for
  below the page's own «[doc. web n. N]», since the links above it grow: at the line of either register («Registro
  dei provvedimenti», «Registro delle deliberazioni») or at the Garante's heading in capitals («IL GARANTE PER LA
  PROTEZIONE DEI DATI PERSONALI»), whichever comes first, when it follows the title within two blocks or no title is
  found; else at the title, so that an index under it, or the document's own words before an act it reproduces, stay
  in; else the whole element. **In doubt it begins earlier**: a link too many can be borne, an act cut short cannot.
  `inizio` in the answer says which rule spoke (`registro`, `intestazione`, `titolo`, `documento`): a `documento`
  page (an FAQ, a translation) is of a kind none of the pages read was, and takes no mark until one is. A CONSOB document is its whole element. **The parts** (`parts.py`, `parti` in the
  answer: `{parte: atto | allegato | traduzione, da, a}`, UTF-16 units of the projection) say where an
  annexed guideline and an English translation begin; they are absent when none is recognised (an
  attachment after the notes is not), and never change the text. `tests/test_measures_text_frozen.py`
  (synthetic pages) and its `_local` twin (real pages in the git-ignored
  `fixtures/measures/private/`) hold the projections as a SHA-256 and a length; **frozen for
  the Garante since 28 December 2026** (G-886): neither a character nor the place where a text begins may
  change by our hand, and no value is recorded again. The limits of the opening rule are held by
  `tests/test_measures_opening_frozen.py`; `html_text.py` is common to CONSOB, whose reader may be corrected only in
  `consob.py`. A page the Garante changes is another matter: its marks
  are found again by their context, or listed. CONSOB's is not frozen yet, and takes no mark.

## The copies

- **Read on request, kept briefly, never an archive** (the owner, G-531): a document 24 hours
  (`measures_found`), an absence and a page of a search an hour, a failure never;
  `sweep_measure_caches` deletes the expired copies on the decisions' beat. A page that is not
  what a reader knows (`SourceChanged`) is a failure of the source, never «not found».

## `/fetch_measure`

- `/fetch_measure` — one measure of an authority, or one of its documents: a Garante reference
  `{autorita: garante_privacy, numero, data | anno, docweb?}` (the register number, a string of
  digits, with its day or its year; a web document number beside it is the page read first), a
  CONSOB one `{autorita: consob, tipo: delibera | comunicazione | richiamo_attenzione, numero, data?,
  anno?}`, or a document with no number: `{autorita: garante_privacy, docweb}`, `{autorita: consob,
  pagina}` (a slug of the Bollettino, never an address). Unknown fields are refused, their names
  never repeated in the answer. → `esito`
  trovata 200 (`autorita`, `identita` or null, `attributi`: `titolo`, `data`, `tipologia`, `docweb`,
  `pagina`, `data_pubblicazione`; `testo: {testo}`; `intestazione` when the page has the portal's
  lines above the measure; `fonte: {nome, url}`; `proiezione_sha256`, the SHA-256 of the text's
  projection, `html_text.projection` in UTF-8, which a mark is stored with: not the text's as served, which
  is what `testo_sha256` means for a decision), ambigua 200 (`candidati`), non_trovata 404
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

## `/search_measures`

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
