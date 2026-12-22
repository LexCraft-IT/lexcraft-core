# New official sources: transposition, the Gazzetta Ufficiale, the bills, CeRDEF

Date: 22 December 2026. Status: **decided, not built** (G-831…G-836, 21 December 2026, §1). No question is open for the
owner. What this spec chose on its own is listed in §9 and can be overturned. What nobody has measured yet is in §10,
each item with the pull request that measures it.

It rests on a read-only inventory made on 21 December 2026 with a few live requests per source and an honest
User-Agent. No code was written.

## 1. The owner's decisions

| G | Question | Answer, word for word |
| --- | --- | --- |
| G-831 | The Gazzetta Ufficiale: how far? | ««Pubblicato in GU» su ogni atto, più il lettore degli atti che Normattiva non ha e il sommario del giorno» |
| G-832 | Notes and highlights on acts of the Gazzetta and on bills? | «Sì, con il testo congelato come per norme e sentenze» |
| G-833 | Show on an act the bills about it? | «Sì, dietro un pulsante: «DDL che citano quest'atto nel titolo»» |
| G-834 | Bills: only their progress, or the text too? | «Prima l'iter, poi anche il testo» |
| G-835 | CeRDEF: what do we take? | «Tutto, compresa la Cassazione dal 1979» |
| G-836 | The order, each source in the app too | «Recepimento e «Pubblicato in GU», poi GU, poi DDL, poi CeRDEF» |

None of the four is in the core today. mcp-legal-it reads all four: its readers are ported as the Garante's and CONSOB's
were (design 2026-12-12-authorities-soft-law, «Porting»), rewritten in the core's shape, never imported. A file that
copies code carries its Apache-2.0 notice.

## 2. Rules for the four

- **The gate.** Each site goes through `SiteGate`: one request at a time, at least a second apart, each sent once; a 403
  or a 429 closes it for ten minutes. Our own User-Agent, never a browser's.
- **A failure is a failure.** An answer of an unknown shape, a refusal in a 200 page or a timeout is
  `fonte_non_raggiungibile` (503), never «nessun risultato». This matters most for CeRDEF, which answers 200 when it refuses.
- **Brief copies, no archive.** A text of the Gazzetta or of a bill is kept 24 hours, a search 1 hour, an absence
  1 hour, a failure never. A decision keeps the decisions' own times.
- **Addresses are never built from a user's words**, except the ELI, whose parts are checked one by one (date, code,
  series) against strict patterns.
- **Rule 23** binds every text that takes a mark: the projection is the decisions' (each block stripped, joined, every
  `\n` removed). A frozen test holds the SHA-256 and the length of synthetic pages, its `_local` twin those of real pages
  kept out of the repository. It is in place **before** the pull request that first stores a mark on that text.
- **Rendering.** Text from a source is drawn as text, never as the source's HTML.
- **The app.** Each source is also one the app reads itself (`apps/server/src/local/sources.ts`, its `BODY_FIELDS`, the
  price in `scrapeGate.ts`, the egress list), in the same round and not later (G-836).
- **The path of a change**: contracts (a minor) → core, Python then server → web → MCP → the app's pin.

## 3. First: transposition and «Pubblicato in GU»

Metadata only: no text of its own, so no marks, no rule 23, no migration.

### 3.1 «Pubblicato in GU»

Normattiva's page of an act, which the core already fetches, carries the date, the editorial code (`codiceRedaz`) and
the link «(GU n.192 del 18-08-1990)» to the official PDF. The act's answer gains
`gazzetta: { data, numero, codice, serie, url_eli, url_pdf }`, each field present only when the page says it.

On every act read from Normattiva: **«Pubblicato in GU n. 192 del 18 agosto 1990»**, with the act on the Gazzetta's site
and the PDF. An act whose page does not say it has no line, never a guess.

### 3.2 Transposition

Two official and independent sources:

1. **The Gazzetta's ELI page** of the Italian act: `eli:transposes` names the directive (legislative decree 177/2021 →
   `dir/2019/790`). From the act to the directive.
2. **CELLAR**, the Union's SPARQL endpoint: the national measures (MNE) of a directive, with kind, title, number and
   date of the Gazzetta. From the directive to the acts.

`POST /fetch_transposition` takes an Italian act or a directive's CELEX and answers the other side, each row with the
source that says it (`gazzetta`, `cellar`, or both). The two are joined on the act's date and editorial code or, failing
that, on kind, number and year. A row that only one source gives is shown as such; a disagreement shows both. When one
source fails, the other's rows are shown with «una delle due fonti non ha risposto».

Measured by mcp-legal-it and kept: bind the query to the directive first, or it times out; one measure can transpose
several directives; `id_local` is unreliable; for Italy CELLAR's «entry into force» is often the Gazzetta's date, so it is
not shown as an entry into force; a regulation has no national measures.

What the lawyer sees:
- on an Italian act: **«Recepisce: dir. (UE) 2019/790»**, which opens the EUR-Lex reader;
- on a directive: **«Recepita in Italia da: d.lgs. 8 novembre 2021, n. 177»**, which opens Normattiva's reader, plus the
  link to the page of the Dipartimento per gli Affari europei with the concordance table, when there is one. That site is
  linked, never read;
- in ⌘K: «dir. 2019/790 recepimento».

MCP: `lexcraft_recepimento`, web and app.

## 4. Second: the Gazzetta Ufficiale

The **serie generale**. The special series and Parte II are outside this round.

- **Identity.** An act of the Gazzetta is its day of publication, its editorial code and its series, as in its ELI:
  key `gu:sg:2021-11-27:21G00192`, page `/gazzetta/sg/2021-11-27/21G00192`. The number of the act («d.m. 9 dicembre
  2026») is an attribute: many ministerial decrees have none.
- **One act, one reader.** An act Normattiva has opens in Normattiva's reader, with the line of §3.1. The Gazzetta's reader
  is for the others: ministerial decrees, resolutions, notices. The Gazzetta's text is the one of the day of publication:
  the page says «Testo pubblicato il …: non riporta le modifiche successive».
- **When Normattiva gains an act later**, the Gazzetta's item stays as it is, with its marks, and the page adds «Ora anche
  su Normattiva». Nothing is moved from one text to the other: they are two texts.
- **The text** is `div.dettaglio_atto_testo` of the pages named by the act's own menu (`caricaArticolo`), in the menu's
  order. A missing page makes the read fail: a text with a hole in it is never served.
- **The day's summary**: «Gazzetta di oggi», from `/eli/gu/{date}/{number}/sg`, the day found through the RSS feed; the
  acts by issuer, each opening its reader. Earlier days from their date.
- **Search**: the site's own form, a POST in a session with every field present (one missing answers 500). It is the
  fragile part: a pull request of its own, after the reader. If it breaks, the reader and the summary stand.
- **⌘K**: «GU 27/11/2021», «DM 9 dicembre 2026 salute».
- **In a dossier**: a new item type, `atto_gazzetta` (migration, reserved through the orchestrator), with notes and
  highlights (G-832).
- **MCP**: `lexcraft_cerca_gazzetta`, `lexcraft_leggi_atto_gazzetta`, `lexcraft_sommario_gazzetta`.

## 5. Third: the bills

### 5.1 Their progress (first)

**The Senate's SPARQL endpoint** (GET only) holds the readings of **both** Chambers, joined by `idDdl`. The Chamber's own
endpoint is suspended until 25 January 2027 and is not needed.

- **Identity.** A reading: Chamber, legislature and number with its suffix: key `ddl:s:19:1146`, `ddl:c:19:2212`,
  `ddl:s:19:562-b`. Without a legislature «S. 1146» is the current one's. The bill is the set of its readings (`idDdl`),
  an attribute that joins them.
- **What the lawyer sees**: title, who proposed it, its readings in order with their dates and state, the law it became
  (which opens Normattiva), links to the official pages. The Senate's pages answer a program with a challenge: linked,
  never read.
- **On an act**, behind a button (G-833): **«DDL che citano quest'atto nel titolo»**. Those words and no others: the source
  does not say which bill amends which act, and the list must not suggest it. Nothing is asked until the button is pressed.
- **⌘K**: «S. 1146», «AS 1146», «AC 2212», «ddl intelligenza artificiale».
- **Kept from mcp-legal-it**: literals compared as `xsd:string`, or nothing matches; `2100-01-01` is a placeholder, shown as
  no date; the firewall refuses `bif:contains` with `or`/`and`; twin bills with the same title are not one bill.
- **MCP**: `lexcraft_cerca_ddl`, `lexcraft_iter_ddl`.

### 5.2 Their text (then)

- **The source**: the Senate's Akoma Ntoso, published in bulk (`SenatoDellaRepubblica/AkomaNtosoBulkData`, CC BY 4.0: the
  attribution is on the page and in every export). One bill's file is fetched, never the whole repository. A
  reading at the Chamber with no such file has a link to its printed PDF and no text here.
- **AKN is the text here**, unlike Normattiva's: root rule 23 bars it as the display text of a norm because the marks were
  taken on the HTML. A bill has no other text of ours, so there is no earlier mark to lose.
- **What is frozen** (G-832) is a reading's text: S. 1146 and its -B are two texts and two items. The files change in the
  repository, so an item keeps the fingerprint of the text its marks were taken on. A read with another fingerprint says «Il
  testo è cambiato alla fonte» and lists the marks that no longer land, as a decision does; it drops none in silence.
- **In a dossier**: a new item type, `disegno_di_legge` (migration), in the pull request of the text.

## 6. Fourth: CeRDEF

The tax case-law database of the Ministry of Finance (`def.finanze.it`), taken whole (G-835). It is **an aggregator**: its
form lists 333 issuers. Most are tax courts; the others are the Cassazione, the Corte costituzionale, the Consiglio di
Stato, the C.G.A.R.S., the TARs, the Union's courts, the Corte dei conti, ordinary courts, and a few that are not courts.

### 6.1 One decision, one identity, one entry

**CeRDEF is a place where a decision is read, never part of its identity.** No key contains «cerdef» or its GUID; the GUID
is an attribute, used to open the page.

| Issuer in CeRDEF | Identity | Text |
| --- | --- | --- |
| Tax courts, of any age | a new court, §6.3 | CeRDEF |
| Cassazione | the one we have: `cassazione:{civile\|penale}:{number}:{year}` | §6.2 |
| Corte costituzionale | the one we have | always the Court's open data, whole since 1956 |
| Consiglio di Stato, C.G.A.R.S., TARs, the Union's courts | the ones we have | always our readers; CeRDEF only says that the decision exists |
| Corte dei conti, courts of appeal, tribunals, others | none yet | read from the search, marked «non salvabile»; not stored in a dossier until the convention gives that court an identity |

A search that asks both CeRDEF and another source **merges the rows by key before showing them**. Two rows with one key
are one entry, which opens our reader; the entry may add «anche in CeRDEF», with the link. The same holds in a dossier,
in ⌘K, in the graph and for the MCP: the key is the same, so adding the decision twice finds the first.

### 6.2 The Cassazione since 1979

Italgiure serves the last five years. CeRDEF adds the older tax decisions.

**Which text.** In this order:

1. **Italgiure, whenever it has the decision.** Its reader, its cache and its frozen text do not change by one character.
   CeRDEF is not asked for the text.
2. **CeRDEF, only when Italgiure has answered that the decision is outside its archive** (`fuori_archivio`). The text is
   marked `testo_origine: "cerdef"` and the page says «Testo della banca dati CeRDEF del Ministero dell'economia».
3. **Never when Italgiure failed.** Unreachable stays unreachable: the same decision would otherwise have one text on one
   day and another on the next, and the marks of the first would not land on the second.

**When a decision leaves Italgiure's five years**, its text here would pass from the first source to the second. The two
are the same decision and not the same characters. So:
- the server records, for a decision in a dossier or with marks, the origin and the fingerprint of the text they were taken
  on; when the text served has another fingerprint, the page says so and lists the marks that do not land
  (`UnmatchedAnchors`), none deleted, none moved. A dossier item keeps the two in its content; a mark made outside a
  dossier needs them on its own row, so this step has a small migration, reserved like the others;
- nothing is re-anchored by likeness: rule 23 allows no fuzzy match.

**The archive, civil or criminal.** The key needs it, two decisions of one year can share a number, and CeRDEF's line says
only «Sezione/Collegio 5». The number 5 is no proof: there is a fifth civil section and a fifth criminal one. It is read,
in order, from the heading of the decision's own text («Sezione tributaria civile», «Terza sezione penale»), then, within
the five years, from Italgiure, when just one archive has that number with that date. If neither says it, the decision is
read and **not stored**, with «archivio non determinato»: a wrong key would join two decisions.

**The number's year** is the year of deposit. Whether CeRDEF's date is the deposit's or the decision's is measured first
(§10): in January the two differ.

### 6.3 The tax courts

- **Court** `giustizia_tributaria`, with `grado` (`primo`, `secondo`, `centrale`), `sede`, the kind of measure, number and
  year: key `giustizia_tributaria:primo:modena:sent:123:2024`.
- **One seat, one slug, across the reform**: «Comm. Trib. Prov. Modena» and «Corte di giustizia tributaria di primo grado di
  Modena» are the same seat; the label writes the name the court had on the decision's date. The seats are a closed list in
  the convention (`tax-seats.json`), as `tar-seats.json`, built from the form's own values, spelling oddities included
  («Aquila», «Comm. Trib. primo grado Ivrea»). A name outside the list is not guessed: read, not stored.
- **Labels** (proposed): «CGT I grado Modena, sez. II, 12 marzo 2024, n. 123», «CTP Modena, …» before 2023, «CGT II grado
  Emilia-Romagna, …», «CTR Emilia-Romagna, …», «Comm. trib. centrale, …».
- **The text** is the decision's, with a frozen test. The `massima`, where CeRDEF gives one, is shown above it, marked as
  CeRDEF's and outside the text: it takes no mark.

### 6.4 The portal

A POST of the advanced form in a session, 50 rows at a time, the answer in XML inside a script variable; the detail by GUID.
- **A filter value the portal does not know gives zero rows and no error.** The values are checked against the live form once
  a day; a missing one is a failure of the source.
- An unknown GUID answers 500 with a `NullPointerException`: that, and only that, is «non trovata».
- XML from the portal is parsed with entities and external references off.
- The form has already changed once. The page must say «CeRDEF non risponde come previsto», never show an empty list.

**In the lawyer's hands**: the tax decisions are in «Ricerca giurisprudenza» with a filter of their own, in the decisions'
reader, in dossiers (the existing `sentenza` item: no new item type). **MCP**: no new tool; the tools for decisions
read the new court.

## 7. Pull requests

| # | Source | contracts | core | web | mcp |
| --- | --- | --- | --- | --- | --- |
| 1 | Transposition and «Pubblicato in GU» | 1 | 1 | 1 | 1 |
| 2 | Gazzetta: reader and summary; search; dossier item and marks | 1 | 3 (one with a migration) | 2 | 1 |
| 3 | Bills: progress; then text, item and marks | 1 | 2 (one with a migration) | 2 | 1 |
| 4 | CeRDEF: tax courts; then the Cassazione | 1 | 2 (one with a migration) | 1 | 0–1 |

About 20 in all. Each source is finished, web and app, before the next begins, and can be released alone. The first
measurement of each row of §10 comes before its code.

## 8. Tests

- Golden cases in the contract: the acts' and bills' keys and pages, the tax courts' keys and labels before and after 2023, and
  for the overlap **the same Cassazione decision given by Italgiure and by CeRDEF, with one key**.
- Merging: two sources and one key are one entry; two archives with one number stay two.
- The Cassazione: found in Italgiure → CeRDEF never asked; `fuori_archivio` → asked; a failure → not asked and 503.
- The existing `test_decisions_text_frozen.py` passes **unchanged**: no golden value is recorded again.
- A frozen test for each of the three new texts; a refusal in a 200 page is a 503 for every reader.
- Web: 390 px, dark theme, and the words of §3–§6 as written here.

## 9. Chosen here, not by the owner

- The serie generale only, in this round (the choice he made was described so).
- The two sources of a transposition shown with their provenance.
- Italgiure always first, CeRDEF only for `fuori_archivio`, and no switch of text when a source fails.
- A decision whose archive, seat or court is not certain is read and not stored.
- The fingerprint kept with marks on bills and decisions, and the notice when the text has changed.
- The labels of §6.3, the names of the item types and of the tools.

## 10. To measure first

| What | Before |
| --- | --- |
| How far back the Gazzetta's ELI pages and `eli:transposes` go | row 1, core |
| Whether every kind of act on Normattiva has the «(GU n. …)» link | row 1, core |
| The Gazzetta's text of an act with annexes and tables | row 2, the reader |
| How soon the Senate's files follow a bill, and how often one changes | row 3, the text |
| CeRDEF's date: decision or deposit; the heading's words for the archive, by decade | row 4, any key |
| Of the Cassazione's decisions before 2021, how many have a text and not only a `massima` | row 4, the Cassazione |
| Whether CeRDEF tolerates an honest User-Agent (`robots.txt` answers 403) | row 4, any code |
| The size of the tool definitions with the new tools | each row, mcp |
