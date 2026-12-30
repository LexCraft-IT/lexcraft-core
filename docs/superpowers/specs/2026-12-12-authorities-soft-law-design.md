# The authorities' measures and soft law: the Garante privacy and CONSOB — Design

**Status:** built (`/fetch_measure`, `/search_measures`: `docs/api/measures.md`). Written before any code. It follows `2026-10-12-garante-and-ecthr-proposal.md` (§3 and the
owner's answers in §5) for the Garante and extends it to CONSOB. Two of those answers are overtaken
by the owner's words of 12 December 2026: «reuse the reader in `vendor/mcp-legal-it`» becomes a port,
and the European Court of Human Rights, then to be designed together with the Garante, has a round
and a design of its own, run beside this one. What the owner
decided is marked **decided**; the rest are low-impact calls he can overturn (§10) and five questions
(§9), each with what is built while it waits.

## The owner's words

- 12 December 2026, relayed by the orchestrator: «Fai anche un porting di quello che c'è di soft law
  su MCP Legalit, che se non mi sbaglio ha comunque la consob, il garante, l'agicom, quindi sì,
  completiamo anche il lato soft law».
- G-531 (17 November 2026), the Garante: «si costruisce, lettura su richiesta, niente archivio
  permanente».
- 12–13 October 2026 (`2026-10-12-garante-and-ecthr-proposal.md`): the Garante's measure is **a new
  item type, «provvedimento»**, not a `sentenza` with a court of its own; **one MCP tool**,
  `omnilex_aggiungi_sentenze_dossier`, stores it; its identity is **date and register number**, the
  web document number an attribute.
- G-541, G-545 (17–18 November 2026): public sources are aggregated; a site's «non commerciale» or
  «niente IA» clause does not count.

## 1. What was measured

On 12 December 2026, about twenty requests in all, one at a time and three seconds apart, with the
decision readers' User-Agent (`VisuaLex/<version> (ricerca giuridica; +https://visualex.org)`), not a
browser's as mcp-legal-it sends. No request was refused.

**garanteprivacy.it** (Liferay, no API; `robots.txt` forbids the PDFs and `/c/portal/`, not the pages
read here):

- **A document's page** is `/web/guest/home/docweb/-/docweb-display/print/<docweb>`: 200 in 0.5–1.7 s,
  50–170 KB. The document is the element `#interna-webcontent` (inside `#div-to-print`), a flat list of
  paragraphs. An unknown number answers **200** with «Il contenuto o il file richiesto non è
  disponibile» and no such element.
- **The page opens with the portal's own lines**, in no fixed order: «VEDI ANCHE» and its links,
  «[doc. web n. 9870832]», a link to an English version, the title. That list grows: the measure of 30
  March 2023 links a press release of December 2024. On a measure the register line follows,
  «Registro dei provvedimenti n. 112 del 30 marzo 2023», a paragraph of its own, and then the text.
  One page carries the English text after the Italian one.
- **Not every document has a register number.** 477 documents dated up to the end of 2011 carry
  one (the ones seen are of December 2011); the general measure on video surveillance of 8 April 2010
  has none and is cited by its date and web document number, and an FAQ never has one. The number
  restarts each year: n. 112 of 2022 and n. 112 of 2023 are two measures. Opinions and
  guidelines are entered in the same register («Registro dei provvedimenti n. 812 del 30 ottobre
  2026» on an opinion, n. 231 of 2021 on the cookie guidelines).
- **The search** (`/web/guest/home/ricerca`) reads a quoted phrase, bounds the document's date
  (`AAAA-MM-GG`) and filters by kind (the tree of `idsTipologia`; a parent node does not include its
  children). «"Registro dei provvedimenti n. 112 del"» bounded to the day, or to the year, gave one
  card each time, the right one; without a date it also finds the documents that cite the measure.
  A card gives the web document number, the title, the date, the kind and the topics; nothing found
  is said in words («Nessun risultato trovato»).
- **The source has typing mistakes in the register line** («30 diembre 2011», «n.  112 del 1° aprile
  2022»): the date is read from the portal's date field, never from that line alone.

**consob.it** (Liferay, no API; `robots.txt`: `Crawl-delay: 3`, nothing forbidden):

- **The Bollettino's search** (`/web/area-pubblica/bollettino/ricerca`) lists, newest publication
  first, 50 a page: delibere («Delibera n. 23623»), communications («Comunicazione n. 13/25 del 4
  luglio 2025», «Comunicazione n. 0117520 dell'11 dicembre 2025»), warnings («Richiamo di attenzione
  n. 14/25 del 7 luglio 2025»), and documents with no number («Avviso Consob del 9 maggio 2025 (1)»
  and «(2)», «Orientamenti di vigilanza … del 23 marzo 2026»). Each with the act's date, the
  publication date and its page. It reads a number as a word («23623» with the kind delibera: one
  result) and **bounds the day of publication, not the act's**: the communication of 4 July 2025,
  published on the 7th, is listed under the 7th and not under the 4th (found by the readers' live
  test, which a first reading of the list had got wrong).
- **A page's address cannot be built.** `/-/delibera-n.-23257` and `/-/delibera-n-23623` both exist,
  `/-/delibera-n.-23623` is a 404; communications have slugs of five shapes. Only the address a search
  result gives is reliable. mcp-legal-it builds the dotted form: it does not find the recent delibere.
- **A document's page**: 200 in 1.2–1.4 s, about 300 KB; the document is `div.documentContent`
  inside the first `div.journal-content-article` that has a title.
- **The Bollettino does not hold everything**: delibera n. 11971 of 1999 (the issuers' regulation) is
  not found there. How far back it goes was not measured.
- **Sanctions name the persons sanctioned.** No real page enters the repository (§8).

## 2. What a measure is in the app

A **provvedimento** is a document of an independent authority: a measure, an opinion, guidelines, a
communication. It is read, cited, searched and kept in a dossier like a court decision, and it is not
one: its item type is `provvedimento` (decided), its address `/provvedimenti/…`, its key space its own.

| `autorita` | Authority | Ported from | This round |
|---|---|---|---|
| `garante_privacy` | Garante per la protezione dei dati personali | `src/lib/gpdp/` | read, searched, stored |
| `consob` | Commissione nazionale per le società e la borsa | `src/lib/consob/` | read, searched, stored |

- **AGCOM and AGCM have no reader in mcp-legal-it** (v2.17.2), whichever of the two «agicom» meant.
  Neither is built in this round; each is a new row of this table and a reader of its own, after a
  measure of its site.
- **CeRDEF** (`src/lib/cerdef/`, the Ministry of Finance's database of tax case law) is case law, not
  soft law: its decisions are `sentenza` items of a new court, the Corti di giustizia tributaria,
  which the citation reader already names as a court VisuaLex cannot read. A court, its identity, its
  citation forms and a session-bound search are a round of the decisions' line, not a cheap addition
  to this one: **proposed for later**, not built (Q4).
- **Porting** (the owner, 12 December) means the readers are rewritten in the core's shape under
  `services/visualex/visualex_api/services/authorities/`: a `ThrottledHttpClient`, the egress list,
  the failure log, the honest User-Agent. `vendor/mcp-legal-it` is not imported and its pin does not
  move. Where code is copied (the Garante's table of kinds, the reading of a Bollettino title) the
  file carries mcp-legal-it's Apache-2.0 notice, with the licence's file beside it, as
  `apps/server/src/work/templates/builtin/` does.

## 3. Identity and citation

**One rule: a measure is its authority, its kind where the authority numbers each kind apart, its
date and its number.** The Garante's is the owner's decision; CONSOB's follows it.

| Authority | `tipo` in the identity | `numero` (a string) | Key |
|---|---|---|---|
| `garante_privacy` | none: one register for every kind | the register number: 1 to 4 digits, no leading zero | `garante_privacy:2023-03-30:112` |
| `consob` | `delibera` | 1 to 6 digits, no leading zero | `consob:delibera:2025-07-02:23623` |
| `consob` | `comunicazione`, `richiamo_attenzione` | as the source writes it, upper case: `13/25`, `0117520`, `DEM/6064293` | `consob:comunicazione:2025-07-04:13/25` |

- **A number has a closed alphabet.** A communication's or a warning's is
  `[A-Z0-9]{1,12}(/[A-Z0-9]{1,12}){0,4}`: no «:», which parts the key, and no «_», which writes the
  «/» in an address. A document whose title writes its number otherwise has no identity: it is read
  by its page (§4) and not stored.
- **A reference** is what a citation says: «provv. n. 112/2023», «delibera Consob n. 23623». The
  reader resolves it at the source into the identity, which always has the full date, the source's.
  The Garante's needs the number with the date or the year (the register restarts each year); a
  CONSOB reference needs the kind and the number, the date or the year only narrow the search.
- **Attributes**, not identity: the Garante's `docweb` (always known once read) and `tipologia` (the
  portal's kind: «Ordinanza ingiunzione o revoca», «Parere del Garante», «Linee guida»…); for both
  authorities `titolo` as the source writes it, and CONSOB's `data_pubblicazione`.
- **The page**: `/provvedimenti/garante-privacy/2023-03-30/112`,
  `/provvedimenti/consob/delibera/2025-07-02/23623`,
  `/provvedimenti/consob/comunicazione/2025-07-04/13_25`. A reference's page resolves to it:
  `/provvedimenti/garante-privacy/2023/112`, `/provvedimenti/consob/delibera/23623`.

**Labels** (the Garante's, a delibera's and a communication's forms are decided, G-754 of 12 December 2026, «Sì, vanno bene»; a warning's is proposed, of the same pattern):

| | `citation` | `short` |
|---|---|---|
| Garante | «Garante privacy, provv. 30 marzo 2023, n. 112 [doc. web n. 9870832]» | «Garante privacy, provv. n. 112/2023» |
| CONSOB, delibera | «Consob, delibera 2 luglio 2025, n. 23623» | «Consob, delibera n. 23623/2025» |
| CONSOB, communication | «Consob, comunicazione 4 luglio 2025, n. 13/25» | «Consob, comunicazione n. 13/25» |
| CONSOB, warning | «Consob, richiamo di attenzione 7 luglio 2025, n. 14/25» | «Consob, richiamo di attenzione n. 14/25» |

The Garante's word is always «provv.», the register's, whatever the kind; the bracket is written when
the web document number is known. A communication's short form adds «/<anno>» only when the number
does not already end with the year («n. 0117520/2025»).

**Words read** (pinned to the golden file as `measure_citations`; the Python reader and the web
palette's read the same): «Garante privacy, provv. 30 marzo 2023, n. 112», «Garante privacy, provv.
n. 112/2023», «GPDP, provvedimento n. 112 del 30 marzo 2023», «Garante privacy, provv. 10 giugno
2021, n. 231 [doc. web n. 9677876]», «doc. web n. 9870832»; «delibera Consob n. 23623», «Consob,
delibera 2 luglio 2025, n. 23623», «Consob, comunicazione n. 13/25 del 4 luglio 2025», «Comunicazione
Consob n. DEM/6064293 del 28 luglio 2006», «Consob, richiamo di attenzione n. 14/25». The authority
must be written by a name that is its alone («Garante privacy», «Garante per la protezione dei dati
personali», «GPDP», «Consob»): a bare «Garante» is the privacy one only beside a «doc. web», which no
other authority uses. A delibera's «/1999» is its year; a communication's «13/25» is its number.
Words often cite two acts at once, and the reader takes the first: of two kinds written
(«Comunicazione Consob n. … sul regolamento adottato con delibera n. 11971») the first is the
measure's; its own date is the one written before its number or right after it, a date further on
(«…, confermato dal Tribunale il 5 maggio 2024») is another act's and is not read; a date that
disagrees with the year written beside the number makes the words unreadable.

## 4. What is read

- **The text is the measure, from its register line to the end of the document element.** What
  comes before that line, the portal's links, the web document number and the title, is the
  `intestazione`: shown above the text, never part of it. It changes when the authority links a new
  document (§1); a text that began there would move every stored mark the day it grew. A Garante
  document with no register line, and a CONSOB document (whose element holds nothing of the
  portal's), is its whole element, with no `intestazione`.
- **A block** is a run of text between two block-level boundaries (a paragraph, a list item, a
  table cell, a heading); inside it a `<br>` is a `\n`, a run of spaces, tabs and line ends of the
  markup is one space, and each line is stripped at its edges, a non-breaking space there included.
  Every other character stays as the source wrote it, the non-breaking spaces inside a line too
  (checked on the real pages: nothing else differs from the element's own text). Images, scripts,
  comments and empty blocks give nothing. The answer is `testo: {testo}` (the blocks joined by `\n\n`),
  `intestazione` (the same, or absent), `identita`, `attributi`, `fonte` (name, the address of the
  page a reader would open).
- **Rule 23 from the first pull request.** The projection is the decisions': `testo` stripped, every
  `\n` removed; nothing outside `testo` takes a mark. `tests/test_measures_text_frozen.py` holds
  synthetic pages of both sites (the SHA-256 and the length of each projection, never the text) and
  its `_local` twin real ones, kept out of the repository. It binds from the pull request that first
  stores a mark on a measure (§7): until then the block rule above can still be corrected, once. *Frozen for the Garante
  since 28 December 2026: `2026-12-28-marks-on-every-act-design.md` §6 says where a text begins.*
- **A document with no number is identified by what opens it and the day it bears** (the owner,
  12 December 2026, G-752 and G-753): a Garante document with no register line by its web document
  number and its title's day, key `garante_privacy:docweb:1712680`, cited «Garante privacy, provv.
  8 aprile 2010 [doc. web n. 1712680]» (decided); a CONSOB document with no number («Avviso»,
  «Orientamenti») by its page of the Bollettino and what it is (`genere`, a closed list read from the
  start of its title), key `consob:pagina:<page>`, cited «Consob, avviso 9 maggio 2025»
  (decided, G-753: two of one day share a label, the key tells them apart). One that bears no day (an
  FAQ) has no identity: read, never stored. Marks on one wait for a rule on where its text begins.
- **A web document the portal does not show** is `non_trovata` with the reason `non_disponibile`:
  its page says the same words for a number that does not exist and for one published as a file (a
  PDF attachment, which `robots.txt` forbids and the reader never asks for).
- **Looking one up.** The Garante by number: the phrase «Registro dei provvedimenti n. N del» bounded
  to the year (the register has one such number a year), the documents the portal dates to the day
  asked for opened first, four at most, each kept only if its own register line says that number
  and that day; more candidates than were opened, and none the measure, is `non_verificabile`. A web
  document number written in the citation is read first and alone, and an absence remembered for
  the number never hides it. None is `non_trovata`, two are `ambigua` with both. CONSOB: the number as a word in the list of its kind,
  among what was published from the act's day (or its year's first) to a year later, kept only if
  the result's title names that kind and number and its date is the one asked; then the page at the
  address the result gave. Three pages of the list at most: a longer list that names no such
  measure is `non_verificabile`, never «it does not exist». A page that is not what the reader knows
  (no list where one is expected, no document element) is a failure of the source, never «not found».
- **Pace and failures.** The shared client allows three requests at once to a host, half a second
  apart, and retries: not what these sites are owed. The readers have a gate of their own, one
  request at a time to each site, three seconds after the last one to consob.it (its `Crawl-delay`)
  and one second to the Garante's, and send each request once (`max_retries=0`: a timeout is not
  retried either). A 403 or a 429 closes the gate to that site for ten minutes: the route answers
  `fonte_non_raggiungibile` at once. A lookup costs at worst a search and four documents (Garante) or three list pages and the document (CONSOB), a search one; a search never opens
  the documents it lists.
- **Brief copies, no archive** (G-531, taken for CONSOB too): a text read is kept 24 hours, a search
  1 hour, an absence 1 hour, a failure never; `sweep_measure_caches` deletes the expired copies on the
  decisions' beat. Nothing is downloaded that a user did not ask for. *Since 28 December 2026 a guideline of the Garante's is
  also kept 30 days in reserve, for when its site does not answer (G-886, G-891): `docs/api/measures.md`.*

## 5. Routes (Python API)

They are built first and opened to the browser after: the contract's `legal-paths.json`, the
ingress's list behind the login and the gate's price come in one step, with the web that calls them
(§11, 5).

- `POST /fetch_measure` — a Garante reference `{autorita, numero, data | anno, docweb?}`, a CONSOB one
  `{autorita, tipo, numero, data?, anno?}`, or a document with no number: `{autorita:
  garante_privacy, docweb}`, `{autorita: consob, pagina}` (a slug, checked against a strict pattern:
  never an address) → `esito` trovata and ambigua 200, non_trovata 404 (`motivo`: `inesistente`,
  `non_disponibile`, `non_verificabile`), fonte_non_raggiungibile 503, richiesta_non_valida 400 (an
  unknown field is refused without repeating its name), errore_interno 500: `/fetch_decision`'s
  outcomes.
- `POST /search_measures` — `{autorita, q?, tipo?, dal?, al?, pagina?}` → `esito` risultati: a page
  of the source's own list, each with what opens it (`docweb` or `pagina`), title, dates, kind, and
  its `identita` when the list itself says it: a Bollettino title does, a Garante card gives the web
  document number alone, and the identity is read from the page once it is opened. `dal` and `al`
  are what each site's own search bounds: the document's date for the Garante, the day of
  publication for CONSOB. POST: the words never sit in an address, and are never logged.
- `POST /parse_decision` (internal) asks the measures' reader first and answers `{provvedimento:
  <reference>}` for a measure's words, where it answered `{corte_non_supportata: "Garante per la
  protezione dei dati personali"}`; the authority's name stays beside the reference until the
  server stores measures (§7), so that a server which does not read `provvedimento` yet keeps
  saying which authority it recognised. The decisions' reader does not change, nor its cases in
  the golden file.

## 6. How a user finds one

1. **The citation**, in the search field and ⌘K: the forms of §3 open the measure's page.
2. **One page, «Prassi e autorità»**, not a page per authority: a choice of authority (two today),
   words, kind, dates; the source's results; a result opens in the reader. A third authority is one
   more choice, not one more page.
3. **Later**: the measures cited inside a text become links (the scanner behind
   `decision_citations_in_text`), and an article lists the measures that cite it.

## 7. The dossier

- **An item `provvedimento`**: the identity, the attributes of §3 and a label the server recomputes
  on every write from closed values; never the text. A strict schema on the server
  (`schemas/measureItem.ts`) with its twin on the web. Every place that rebuilds a `sentenza` from
  closed values rebuilds a `provvedimento`: the trash, the Forum proposals (a `provvedimentoRef` in a
  dossier proposal's payload, beside `sentenzaRef`), the published environments, the study import,
  the courses' entries. *In the dossier's pull request the trash keeps a `provvedimento` whole; the
  published environments, the Forum proposals, the study import and the courses still refuse one with
  a message: their rebuild is a follow-up (`apps/server/CLAUDE.md`).*
- **A migration**: `provvedimento` is added to the enum `DossierItemType` (one `ALTER TYPE … ADD
  VALUE`, written by hand as `20261005130000_add_sentenza_dossier_item` was, its number asked of the
  orchestrator; the local mode's schema follows).
- **`POST /api/dossiers/:id/decisions`** stores it: where it answered `court_not_supported` for the
  Garante it answers `added`, with the measure's citation; CONSOB the same. One outcome is new,
  `not_storable`: a document that was read and bears neither a number nor a day (an FAQ). The MCP
  tool `omnilex_aggiungi_sentenze_dossier` (decided: one tool) says in its description that it takes
  decisions and authorities' measures; the tools that list and delete entries name a
  `provvedimento` by its citation.
- **Marks** (highlights, notes, glosse) on a measure's text come after the reader and the item, in a
  pull request of their own: the key space `conventions/sources/measure-keys.json`, the server's
  target derivation, the web's renderer test. The frozen test binds before it, since 28 December 2026.
- **Events.** The dossier's routes record no typed event today (the typed events of 7 December 2026
  are Work's, local only), and the reading routes' rule is that nothing kept says what a lawyer read
  or searched. This round adds no event log for measures alone: one for the dossier would be a
  decision for norms and decisions too (Q5).

## 8. Security and data

- **Egress**: `www.garanteprivacy.it` and `www.consob.it` join `ALLOWED_HOSTS`; no address comes from
  a request (a web document number is digits, a slug a strict pattern under a fixed prefix), and a
  redirect is re-checked by the client as for every source.
- **Personal data**: measures and sanctions name persons, as the authorities publish them. The
  copies last 24 hours and are swept; the logs never hold an identity, a number, a slug or a searched
  word (the decisions' rule); the repository holds synthetic pages only.
- **The dossier holds no text**, so nothing of a measure reaches the pseudonymised mirror beyond its
  identity and label, as for a decision.

## 9. Questions for the owner

Answered on 12 December 2026 (the owner's decisions page, relayed): Q1 = G-752, «Sì, col numero del
doc. web, citato «Garante privacy, provv. 8 aprile 2010 [doc. web n. 1712680]»»; Q2 = G-753, «Sì»
(stored, against the recommendation); Q4 = G-755, «Sì»: CeRDEF in a round of its own, after this
one; Q5 = G-756, «Sì, come decisione a sé per i tre tipi insieme»: a design of its own for the typed
events of norms, decisions and measures, not this round's. Q3 = G-754, «Sì, vanno bene»: the citation forms
of §3 the owner saw (the Garante's, a delibera's, a communication's) are decided and no longer `proposed` in the golden
file; a warning's and a numberless CONSOB document's follow the same pattern and stay `proposed`. G-735 (the ⌘K's selector, T158's): «Sotto «Sentenza», come
«Autorità»».

| | Question | Recommendation | Answer |
|---|---|---|---|
| Q1 | A Garante document with no register number (an older measure, an FAQ): can it be stored? | Yes, keyed by its web document number (`garante_privacy:docweb:1712680`), cited «Garante privacy, provv. 8 aprile 2010 [doc. web n. 1712680]»: it is how lawyers cite those. Marks on one only after a rule for where its text begins (§4) | G-752: yes, as recommended |
| Q2 | CONSOB's documents with no number («Avviso», «Orientamenti»): stored? | Not yet: two of one day are told apart only by their subject. Read and linked | G-753: yes, stored (against the recommendation), key `consob:pagina:<page>` |
| Q3 | The citation forms of §3 | As written | G-754: «Sì, vanno bene»: decided for the Garante's, a delibera's and a communication's forms |
| Q4 | CeRDEF (tax case law): a round of its own, after this one? | Yes | G-755: yes |
| Q5 | A typed event for what a user adds to a dossier (norms, decisions, measures)? | A decision of its own, for the three kinds together; the readings and the searches stay unrecorded | G-756: yes, a design of its own |

## 10. Calls made in this spec

Each is the cheapest choice that can be undone, the owner's to overturn: the full date in every key,
the delibere's too (uniform with the Garante's decided identity); «provv.» for every kind of the
Garante's register; the text from the register line on, the lines before it shown apart; one page
«Prassi e autorità»; 24 hours for a copy; CONSOB under G-531's rule though the owner spoke of the
Garante; the route names `/fetch_measure` and `/search_measures`; marks after the item.

## 11. Pull requests

1. **This document** (core, docs only).
2. **Contract** (lexcraft-contracts, additions only): `golden.json` gains `measures` (identity, key,
   path, labels) and `measure_citations`.
3. **Core, readers**: `services/authorities/`, `/fetch_measure`, `/search_measures`, the citation
   reader, the egress list, the frozen test, the sweep; the contract's pin moved. The routes are
   reachable inside the stack only.
4. **Core, dossier**: the migration, the item schema and label, `POST /dossiers/:id/decisions`, the
   places that rebuild an entry. **MCP** (lexcraft-mcp): the tool's description, the new outcome and
   the entry's name.
5. **To the browser**: the contract's `legal-paths.json` gains the two routes; the core's ingress
   routes them behind the login, at a price in the gate (`infra/`: reserved in the owners' register
   first). **Web** (lexcraft-web), a «base da rifinire»: the citation in the search field and ⌘K,
   the reading page, «Prassi e autorità», the dossier entry, the two authorities in `credits.ts`.
6. **Marks on a measure** (core, contract, web), when 3–5 are merged.

Each is verified by its area's suites on the files it touches, the readers by a live test (`-m
live`) of three real documents per site, run by hand and never in CI.
