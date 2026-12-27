# Court decisions: identity, readers, texts, caches (`services/visualex`)

## The modules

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
  judgment was done in the other language; one request at a time, one attempt, and a refusal
  pauses it for thirty minutes, `services/source_pause.py`; the identity is the first application's number and year with
  the day of the judgment, `Identity.data`; design 2026-12-12-ecthr-reader), `resolver.py` (one outcome, lookups
  cached per archive), `http.py` (the readers' own `ThrottledHttpClient` and honest
  User-Agent); behind `POST /search_decisions` and `POST /fetch_decision_pdf`: `search.py`
  (an article or a topic as one Solr query), `search_route.py`, `pdf_route.py`; behind
  `POST /search_eu_case_law`: `eu_case_law.py` (the Union's courts' decisions that cite an article,
  from CELLAR).

## `/fetch_decision`

- `/fetch_decision` — one court decision: `{corte: cassazione | corte_costituzionale |
  corte_giustizia_ue | tribunale_ue | corte_edu, numero, anno, archivio?, sezione?}` (`corte_edu` by the application's
  number and year, with `data?`, the day of the judgment; the two courts of the Union
  by their case, C-634/21 as 634 and 2021, decided by the owner, Q10 of the 2026-10-12 design; a joined case answers the first case's judgment with the notice `causa_riunita`, two
  judgments of one case are `ambigua`; `consiglio_di_stato | cgars | tar` with `provvedimento?` (the
  kind, the ECLI's suffix: `sent`, `ocau`…), `tipo?` (`sentenza | ordinanza | decreto`), and for a TAR
  `sede` (a slug of `tar_seats.py`) or `regione`: no kind named is a sentenza, and a year holding
  none is `ambigua` with what it holds; `sezione: "plenaria"` is the Adunanza plenaria's decision (kind `aple`,
  numbered apart from the sections'), and when there is none with that number the others are offered as `ambigua`, never
  opened; a number both have, with no section named, is `ambigua`; the section named tells two measures of a kind
  apart, and another section than the one named is told by the notice `sezione_diversa`; a region is searched at each of its seats, the seat found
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

## `/fetch_decision_pdf`

- `/fetch_decision_pdf` — `{corte: cassazione, archivio, numero, anno}` → the court's original
  PDF of a decision as `application/pdf` bytes (an attachment), the ones a lookup cached or
  fetched once; `non_disponibile` 404, fonte_non_raggiungibile 503, richiesta_non_valida 400.
  Served only behind the login

## `/parse_decision`

- `POST /parse_decision {"citazioni": [...]}` — internal (the server's `POST /api/dossiers/:id/decisions`;
  not routed by the ingress, not proxied by Vite): 1–10 decisions cited in words (at most 300
  characters each) → one reading each, in order: `{riferimento}` (what `/fetch_decision` takes),
  `{corte_non_supportata: "<court>"}` (a court recognised that LexCraft cannot read: the Consiglio di
  Stato's pareri, the Corte di giustizia tributaria) or `{non_riconosciuta: true}`.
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
  The Corte EDU is read by its application («Corte EDU, ric. n. 1234/05», with the judgment's day when written).
  No request leaves. Anything else is a 400 `richiesta_non_valida`. Design:
  docs/superpowers/specs/2026-10-12-decisions-mcp-and-eu-courts-design.md §2.1

## A decision found is not a text found (gotcha 33)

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

## The Cassazione's text

The Cassazione's text is read from the court's original PDF (`decisions/pdf_text.py`, then
`italgiure.py`). What comes before the first heading of the reasoning («FATTI DI CAUSA»,
«RILEVATO CHE», «RAGIONI DELLA DECISIONE»…, letters compared without spaces) is the
`epigrafe`, as for the Consiglio di Stato and the Corte costituzionale, when it holds the
court's words («REPUBBLICA ITALIANA», «ha pronunciato», «SENTENZA»…); the cut falls at a
paragraph boundary, so the projection is the same (F12, 13/12; 19 of 19 cached PDFs, 17
split; of the other two, one has no heading before its reasoning, one reads as four paragraphs). The field's text is not split: its cut would fall on a space the projection keeps.
**Decisions the court obscures** (`decisions/obscured.py`): when anything says so and the file's name
does not carry `@oY`, the court's mark of an obscured file, the PDF is neither read (`/fetch_decision`)
nor given (`/fetch_decision_pdf`): the archive's text stands, with `testo_da_archivio`. It is asked before
every other check, and before the file is requested when the field already says it. The signs: any
wording with «oscuramento» or «oscurata», the order to omit names and data when the decision is spread,
art. 52 of d.lgs. 196/2003, and, in the field, asterisks or initials in the names' place. They are looked
for in the whole field and in the whole PDF, whose last paragraph the field can lack. A reasoning that
only discusses such an order counts too: the rule is closed by default. With the mark, and a header that
names the decision, the first words are not compared, since the field opens with the archive's notice.
Such a decision is kept 24 hours, not 30 days, and its file is not kept. A PDF that cannot be
read (no text layer, too long, too slow) says nothing: there the field alone decides.

A PDF can lack part of the decision. `read_pdf` then says why in `attributi.testo_incompleto`, and
the resolver adds the notice `testo_incompleto`: `pagina_scansionata` when a page is an image with
(almost) no text layer and the text has no dispositivo, or a page before the last gave nothing;
`fine_mancante` when there is no dispositivo and the text does not close as decisions do. No
character of the text changes. On the 768 PDFs in the development caches (25/12) it marks five, all of
them cut short; a scanned last page of three lines, all read, is not marked, nor is a decision that ends
«Rigetta il ricorso. Così è deciso» without «P.Q.M.». A dispositivo that stops halfway is not looked
for.
The PDF costs one more request per decision found, with a budget of its own (one try, 8 s,
parse 6 s, the whole step 15 s of the resolver's 25) so a slow PDF falls back instead of
failing the lookup. The PDF is refused when its filename or its first-page header names
another decision (a filename without tags or a PDF without a header is accepted; a damaged
PDF is never accepted); it must also be at least 70% of the field's length and share 10 of
the field's first 20 words with its first 250 (`_plausible`). Some records hold the decision twice
in the field, which made a whole PDF look too short: such a field (a third or more of it repeated)
is measured with each passage counted once (25/12: the six found pass, 0.83 to 1.05). Otherwise (no filename, a PDF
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
it once.

## The Corte costituzionale's text

The Corte costituzionale's open data break lines two ways, and `line_paragraphs`
turns a line break into a paragraph break unless it is a typewriter wrap of at most 80
characters (the texts before about 2001): the page draws a paragraph only between blank
lines, so without it a block is one paragraph. Both add line breaks and nothing else.

The Corte costituzionale's epigrafe opens with the court's head (`corte_cost.with_head`, the one
change of characters the freeze has allowed, the owner's order of 13 December 2026, key `v3`): the
record's `collegio` field, which the reader used to drop (22,449 of 22,450 records have it), after
«LA CORTE COSTITUZIONALE», and «SENTENZA» or «ORDINANZA» after «ha pronunciato la seguente»; those
two formulas are in no field of the open data, so they are ours, kept in `_COURT` and `_KIND_WORD`.
A record with no `collegio` is left as it was.

## The cache keys' versions

Whatever changes the shape of what a reader returns must raise the version in its cache
key (`italgiure:v6:…`, `corte_cost:v3:…`, `curia:v1:…`, one answer per case: the list of its
judgments; `ga:v2:…`, a measure's text by its key, and `ga:v1:search:…`, what a seat lists for a
number and year, kept a day), or the entries cached before are served for up to 30 days. What each version changed is in the comment of `resolver._cass`.

## The frozen texts

The characters of a decision's text are to be frozen like an article's (root rule 23): the readers
may add or move `\n` and move a boundary between blocks, never change another character, and a
cache version bump is for shape only. `tests/test_decisions_text_frozen.py` (synthetic PDFs
and records in CI; real ones in the `_local` twin) pins the projection (blocks stripped,
concatenated, `\n` removed) as a SHA-256 and a length in `fixtures/decisions/frozen_projections.json`.

The freeze binds now that notes and highlights on decisions are stored (PR 4): a change to a
reader that moves the projection's hash is a bug in the reader, never a reason to re-record the
golden. The web app reads the same projection (`decisionProjection` in
`apps/web/app/src/utils/decisionRender.ts`) and its `decisionRender.test.ts` checks the rendered
text against it.

## The Court of Justice's text

The CGUE reader is in it too (`curia_synthetic_*`, documents written for the test; real
judgments as `private/curia_<CELEX>.xhtml` or `.html` in the `_local` twin). It keeps the source's
characters, U+2011 included; it drops the footnote calls and the procedure-language note (which
becomes `lingua_processuale`; any other footnote stays, at the end), the former format's keywords
and summary, and the General Court's closing index. `tests/test_decisions_curia_live.py` (`-m live`) re-reads three real judgments.

## The administrative courts' text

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

## The Court of Human Rights' text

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
