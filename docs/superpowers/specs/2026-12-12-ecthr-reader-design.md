# The European Court of Human Rights as a source — measure and design

**Status:** measured on 12 December 2026; answered by the owner the same evening (§5), the case's name in the label included (G-745); design proposed and, the same day, amended where building it
and its independent review showed a better choice (the address, the labels, the list numbers, the citation
with no court, the case's name: each is marked «amended»). It closes §4 of
`2026-10-12-garante-and-ecthr-proposal.md` («To be measured on HUDOC before choosing»).

**The owner's words.** 12 December 2026: «aggiungiamo […] la corte edu». 13 October 2026, on the
language (§5 Q4 of the proposal): «The original text with an Italian label». 17 November 2026
(G-532), on reuse: the association's use is not commercial, the data are public, everything open.

**Limits set before the measure.**

- Only the Court's own text in its two official languages, English and French. No translation into
  another language is read, stored or shown, the Italian ones included (§2.6).
- HUDOC has no official API. The reader sends one request at a time, under the decision readers'
  own `User-Agent`, and stops asking when the site refuses it (§3.5). No bulk download.
- The text is under root rule 23: the reader's projection is frozen by a test from its first day
  (§3.7).

## 1. What a lawyer writes, and what has to come out

«Torreggiani e altri c. Italia, 8 gennaio 2013, ric. n. 43517/09»: the case name, the day of the
judgment, the application number. The reader has to find that judgment, show that it exists, give
it one identity, and open its text.

## 2. The measure

Thirty-eight requests to `hudoc.echr.coe.int` in about twenty minutes, one at a time, three seconds
apart, sent as `VisuaLex/<version> (ricerca giuridica; +https://visualex.org)`: eighteen searches,
nineteen texts and the site's `robots.txt`. Every answer was a 200, but one 204 (§2.4). No
challenge, no refusal, no rate-limit header.

### 2.1 The sample

Fourteen cases, nineteen judgments among them:

| Case | What it tests |
| --- | --- |
| Torreggiani and Others v. Italy, 8 January 2013, 43517/09 | Chamber, seven joined applications, French only |
| Lautsi v. Italy, 3 November 2009, and Lautsi and Others v. Italy, 18 March 2011, 30814/06 | one application, a Chamber and a Grand Chamber judgment |
| Scoppola v. Italy (no. 2), 17 September 2009, 10249/03 | Grand Chamber; two admissibility decisions on the same application |
| De Tommaso v. Italy, 23 February 2017, 43395/09 | Grand Chamber, separate opinions, footnotes |
| Khlaifia and Others v. Italy, 1 September 2015 and 15 December 2016, 16483/12 | Chamber in French with a later English version, then Grand Chamber |
| Cestaro v. Italy, 7 April 2015, 6884/11 | Chamber in French, a later English version |
| Grande Stevens and Others v. Italy, 4 March 2014, 18640/10 | five joined applications, a table, lists |
| G.I.E.M. S.r.l. and Others v. Italy, 28 June 2018 and 12 July 2023, 1828/06 | Grand Chamber, merits and just satisfaction, the longest text (787 KB) |
| Bărbulescu v. Romania, 12 January 2016 and 5 September 2017, 61496/08 | another State; Chamber in English, then Grand Chamber |
| Von Hannover v. Germany (no. 2), 7 February 2012, 40660/08 | Grand Chamber, two joined applications |
| Guzzardi v. Italy, 6 November 1980, 7367/76 | the plenary Court, the old layout |
| Sud Fondi S.r.l. and Others v. Italy, 20 January 2009 and 10 May 2012, 75909/01 | one application, merits and just satisfaction |
| Darboe and Camara v. Italy, 21 July 2022, 5797/17 | the layout since 2020 («INTRODUCTION», a summary on the cover) |
| a Committee judgment against Italy of 10 December 2026 | a Committee, two days after delivery |

### 2.2 Finding a judgment

The site's own search answers JSON at `/app/query/results`: a query, the columns wanted, a sort,
a page. Asked for an application number among the judgments in the two official languages
(`appno:"43517/09"`, `documentcollectionid2:"JUDGMENTS"`, `languageisocode` `ENG` or `FRE`), it
answers in 0.5–1.9 s (median 0.7) with one row per language version:

- its `itemid` (`001-115860`), `doctype` (`HEJUD` English, `HFJUD` French), `kpdate` (the day of the
  judgment), `ecli`, `appno` (every joined application, the first one first), `doctypebranch`
  (`GRANDCHAMBER`, `CHAMBER`, `COMMITTEE`), `respondent` (`ITA`), `docname` and `isplaceholder`;
- a joined application that is not the first finds the same judgment (`46882/09` → Torreggiani);
- **the search is not exact**: `appno:"814/06"` also answers `30814/06` and `36814/06`. The reader
  must keep only the rows whose `appno` holds the exact number, as the CGUE reader does with its
  case tokens.

Without the two filters the same number also lists what must never be read as the judgment: the
communicated case, the Committee of Ministers' resolutions, the legal summaries, the decisions on
admissibility, and the translations (`HJUDITA`, `HJUDGER`, … up to twenty a case).

The case name alone, with no application number, was not measured: names repeat («Scoppola c.
Italia» is four cases) and a search by name would be a guess.

### 2.3 The identity

The application number alone is not an identity, as the proposal said: 30814/06 has two judgments
(Chamber and Grand Chamber), 75909/01 two (merits and just satisfaction), 1828/06 two, both of the
Grand Chamber. In all fourteen cases **the application number and the day of the judgment name one
judgment**.

The ECLI says the same thing and nothing more. `ECLI:CE:ECHR:2013:0108JUD004351709` is the year,
the day (`0108`), the kind (`JUD`; `DEC` for a decision) and the first application number
(`0043517` `09`). The two language versions of a judgment carry the same ECLI, so it names the
judgment and not a text. Every judgment of the sample has one, the 1980 one included.

So both candidates of the proposal hold, and they are the same information. §3.1 takes the
application number with the date, because that is what a citation carries and what a lawyer can
check by eye; the ECLI is kept as an attribute.

### 2.4 The text

`/app/conversion/docx/html/body?library=ECHR&id=<itemid>` answers the judgment as HTML converted
from the Court's Word file: 49–787 KB, 0.2–3.7 s (median 0.7). All eighteen texts asked for came
whole. The nineteenth request was for a version HUDOC marks `isplaceholder: True` (the English
Torreggiani, which does not exist): it answers **204 with no body**. The reader never asks for a
placeholder.

What the markup is:

- a `<style>` block, then paragraphs `<p>` of `<span>`s. The class names are hashes of the
  formatting (`s10950C61`), the same hash for the same formatting across documents, and say nothing
  of what a paragraph is: structure can only be read from the words;
- **a `<script>` at the end of every body**, injected by the site's content delivery network. It is
  not the Court's text and must never be read as text;
- line breaks `<br>` inside a paragraph (the judges of the composition, one a line);
- no-break spaces used as tabs after a paragraph's number («1.», two U+00A0, the text) and as
  French punctuation spaces; U+2011 non-breaking hyphens;
- superscripts as plain spans («n» + «os»), footnote calls as «[1]» inside the paragraph, the
  footnotes at the very end after a rule, each opening with «[1]»;
- tables (the list of joined applications), one paragraph or more a cell;
- **ordered lists**: in two of the eighteen texts the numbered paragraphs of a separate opinion are
  `<ol type="1" start="3"><li>…`: the number is drawn by the browser and is not in the bytes;
- no image in the sample.

The headings are stable words in capitals: «PROCEDURE» / «PROCÉDURE» (until about 2019),
«INTRODUCTION» (since), «SUBJECT MATTER OF THE CASE» (Committees), «THE FACTS» / «AS TO THE FACTS» /
«EN FAIT», «THE LAW» / «EN DROIT», and one operative heading in every text, «FOR THESE REASONS, THE
COURT …» / «PAR CES MOTIFS, LA COUR …». After the operative part come the signatures, the separate
opinions, the annexes and the footnotes.

**The full text can be read reliably.** The fallback of Q4 («identified, verified, cited and
linked») is not needed today. It stays the answer if the site puts a challenge in front of a
server, as EUR-Lex did: §3.5.

### 2.5 Which language

A Grand Chamber judgment is delivered in both languages («Done in English and in French»). A
Chamber or Committee judgment is delivered in one; the other version, when it exists, is the
Registry's later translation, published in the same collection with nothing in the metadata that
tells it apart. The closing formula tells it only sometimes: the English Khlaifia (Chamber) and
Grande Stevens end «Done in French», but the English Cestaro, also a translation, ends «Done in
English».

What the answers show is the order of publication. In the thirty-one judgments the searches
listed, the eight placeholders all have a higher `itemid` than the version that exists, and the two
English versions that say they are translations («Done in French») have a higher one than their
French original. Two versions delivered together have adjacent numbers. So **the version with the
lowest `itemid` is the one first published**, and a later translation never takes its place. The
exception is the 1980 judgment, whose two versions were loaded in bulk (the English first, while
«the French text [is] authentic»).

### 2.6 What may be reproduced

Read on the Court's site on 12 December 2026:

- «Copyright and Disclaimer»: «The information and texts available on the Court's website may be
  reproduced provided the source is acknowledged (© ECHR-CEDH) and the reproduction is made for
  private use or for the purposes of information and education in connection with the Court's
  activities. This authorisation is subject to the condition that the source is indicated and that
  any such reproduction is free of charge.» Any other use, «in particular […] commercial use»,
  needs the Court's written permission.
- «Case-law translations»: «HUDOC translations into a non-official language are not produced by the
  Registry of the Court […]. All such translations are copyright-protected and may not be reproduced
  or republished electronically, in print or in any other form without prior approval by the
  copyright holder.»

So the English and French texts may be shown, free of charge and with the source named; a
translation into another language may not. The reader asks HUDOC for `HEJUD` and `HFJUD` documents
only, and a test refuses any other kind.

`robots.txt` does not exist: the address answers the site's own page.

### 2.7 A search by article

`article:8`, `respondent:"ITA"`, importance 1 or 2, newest first: 64 rows in 0.7 s, each with its
date, formation, ECLI, application numbers and name. A list of the Court's judgments on an article
of the Convention against a State is one request. §4.2 says why it is not built yet.

## 3. Design

### 3.1 The court and its identity

A court of its own, `corte_edu`, beside the courts of the Union: it stays a `sentenza`.

```jsonc
{ "corte": "corte_edu", "numero": 43517, "anno": 2009, "data": "2013-01-08" }
// key             corte_edu:43517:2009:2013-01-08
// path            /sentenze/corte-edu/43517/2009?data=2013-01-08
// reference path  /sentenze/corte-edu/43517/2009          (no date: resolved, or the choice offered)
```

(Amended: the day is a query of the address, as an administrative court's kind is, `?provvedimento=ocau`.
The web's route is `/sentenze/:corte/:numero/:anno` and the paths are a contract with LibreLex and the
graph: a fourth segment would be a new shape of address, a query is not.)

- `numero` and `anno` are the application's: «43517/09» is 43517 and 2009. The year is written with
  two digits: 55 to 99 are 1955–1999 (the first applications are of 1955), 00 to 54 are 2000–2054.
  A number has at most six digits.
- `data` is the day of the judgment, the one new field of an identity. It is required in an identity
  of `corte_edu`; a reference may lack it (§3.4). The Python route ignores it for every other court;
  the dossier item's schema refuses it there.
- A judgment on joined applications has the first application's identity, as a judgment on joined
  cases of the Court of Justice has the first case's. A reference to another of them resolves to it
  and says so (the notice `causa_riunita`, which exists).
- The ECLI, the formation, the case name, the joined applications and the language of the text are
  attributes.

Decisions on admissibility have the same number and often no date in common with a judgment, and a
kind of their own in the ECLI (`DEC`). They are not read in this round (§4.1); when they are, they
take `provvedimento: "dec"` in the identity and a key of their own, so no key of a judgment moves.

### 3.2 The citation

Proposed, the owner's to decide (in the golden file the labels enter as `proposed`, which a later
answer can correct without breaking anything):

| Use | Form |
| --- | --- |
| citation | «Corte EDU, sez. II, sent. 8 gennaio 2013, Torreggiani e altri c. Italia, ric. n. 43517/09 e altri» |
| citation, Grand Chamber | «Corte EDU, Grande Camera, sent. 23 febbraio 2017, de Tommaso c. Italia, ric. n. 43395/09» |
| citation, the name unknown | «Corte EDU, sez. II, sent. 8 gennaio 2013, ric. n. 43517/09 e altri» |
| short | «Corte EDU, ric. n. 43395/09» |
| identity line of the decision's page | «Corte europea dei diritti dell'uomo · Grande Camera · Sentenza · pronunciata il 23 febbraio 2017 · de Tommaso c. Italia · ricorso n. 43395/09 · ECLI:…» |
| «Copia citazione» on the decision's page | the citation, which already carries the name |

- **Amended (G-745, the owner, 12 December 2026: «Sì, aggiungi il nome della causa»): the citation
  carries the case's name, between the date and the application.** The first draft left it out: a
  stored decision is cited from closed values only (a court, numbers, a real date, a section among a
  few), its label reaches the confirmation dialogs of an MCP client and the dossiers other people
  import, and a name is free text. The owner wants it, so the name enters under four rules that keep
  it from being what a client wrote:
  1. **The server reads it from the source, never from a client.** The name is the `parti` attribute
     the reader gives (`/fetch_decision`), taken by the server when it writes the item: on
     `POST /dossiers/:id/decisions` from the answer it has just read; on the single add, and on an
     update that changes the judgment, by asking the reader again (the lookup is cached by the
     reader, a day for the application's list). The bulk add of items asks nothing and writes no
     name. A `parti` in what a browser or an MCP client sends is dropped and never read. An update
     that leaves the judgment as it is keeps the name already stored. A source that does not answer
     leaves the name out; the write goes on.
  2. **It is sanitised before it is stored**: Unicode letters and combining marks, digits, the space,
     and `.` `'` `’` `-` `,` `&` `(` `)` only, no line break; at most 120 characters; one run of spaces; the shape
     «X c. Y» with a «c.» between two words. A name that does not hold is not trimmed (half a name
     is another name): it is left out, and the label is the one with no name.
  3. **A name another person wrote is never taken.** An entry rebuilt from a published environment,
     a Forum proposal or an imported course loses its `parti`: the label is the one with no name.
     (The name can be read again from the source when the item is next written by a route of rule
     1.) The item schema accepts `parti` only so that what the server itself wrote reads back.
  4. **The label is a function of the identity and of that one attribute**, as before (D9): every
     write recomputes it, and a dossier that is only read writes nothing. A stored `parti` that does
     not pass rule 2 is ignored when the label is made.

  The name is put **verbatim** in the label, as the reader gives it, «e altri» included: «Torreggiani e
  altri c. Italia», and after the application the « e altri» of the joined applications stays,
  «ric. n. 43517/09 e altri». It is the form the parsers already read (§3.2 below) and the one
  «Copia citazione» wrote, so the label, the copy and what a lawyer types are the same words. The
  **short label** (chips, lists, the graph) stays without it: little room is what it is for. The
  courts of the Union are still cited with no parties.
- The case name is the Court's, put in the form Italian lawyers cite it: «v.» becomes «c.», «and
  Others» / «et autres» becomes «e altri», «and» / «et» between two applicants «e», «(no. 2)» «(n.
  2)», and the State takes its Italian name from HUDOC's `respondent` code (a table of the
  Council of Europe's members). The applicant's name is never translated. The name is read from
  the judgment's own line («In the case of de Tommaso v. Italy,»), which has the capitals right;
  when that line is not there (1980: «In the Guzzardi case,») from the title in capitals.
- «e altri» after the number says the judgment joins other applications; they are listed on the
  decision's page, not in the citation (Torreggiani joins seven, others dozens).
- The formation is «Grande Camera», «sez. I»…«sez. V», «seduta plenaria», read from the first line
  of the cover; a formation the reader does not recognise is left out, never guessed.

What the parsers read (`decision_citations`, additions only):

- «Corte EDU, 8 gennaio 2013, Torreggiani e altri c. Italia, ric. n. 43517/09», with the court
  written as «Corte EDU», «C. edu», «Corte europea dei diritti dell'uomo», «Corte eur. dir. uomo»
  or «CEDU», and anything between the court and the number;
- the same with no court, when the words open with a case against a State of the Council of
  Europe and hold «ric. n.»: «Torreggiani e altri c. Italia, 8 gennaio 2013, ric. n. 43517/09».
  (Amended after the review: any «… c. …» was too wide. «Trib. Milano, Rossi c. Bianchi, ric. n.
  1234/2019» is another court's case, and reading it here could open a real judgment that is not
  the one cited.)
- the date as «8 gennaio 2013» or «8.1.2013»; without a date the reference has none and the
  route resolves it (§3.4);
- **«ric.», «ricorso» or «ricc.» before the number is required.** The golden file already holds, as
  decided, that «Corte EDU, 4 dicembre 2008, X c. Italia, n. 30562/04» is not linked in a text, and
  that «Corte EDU, 4 dicembre 2008, S. e Marper c. Regno Unito» (no number) gives no reference.
  Both stay as they are. For the second the API stops naming the Court as one «VisuaLex has no
  reader for», which is a `proposed` value and no longer true.

In a running text (`decision_citations_in_text`) a citation is linked only when the court is
written in it, as for every other court.

### 3.3 The reader

`services/visualex/visualex_api/services/decisions/hudoc.py`, two steps.

**Find.** One query for the application number (§2.2), built from integers and fixed words only.
The reader keeps the rows whose `appno` holds the exact number and whose `doctype` is `HEJUD` or
`HFJUD`, and groups them by day: one group, one judgment. The search being loose, a short number
can answer more rows than a page holds: the reader asks up to five pages of fifty, and an answer
that still holds more rows than it gave is refused, never read as complete.

**Read.** Of a judgment's versions that are not placeholders, the one with the lowest `itemid`: the
one first published (§2.5). One correction: if that text's closing formula says the judgment was
done in the other language only, or that the other text is authentic, the other version is read
instead (one more request; in the sample, the 1980 judgment only). The rule depends on nothing
that a later translation changes, so the text an identity shows does not flip from one language to
the other when the Registry publishes one. The other official version is one click away on HUDOC
(`fonte.url` opens the document's own page).

**The text**, in the reader's own words so that a test can hold it:

- `<style>` and `<script>` are not text;
- each block-level element that holds words (a `<p>`, a list item, a table cell) is a paragraph,
  and so is a run of words beside them; a `<br>` breaks a paragraph into lines; table cells give
  their paragraphs in document order. The list of block-level elements is HTML's own and is part
  of the frozen rule: a line is stripped at its edges, so an element that started breaking a line
  later would drop the space beside it;
- in a line, runs of ASCII whitespace become one space and the edges are stripped (no-break spaces
  too); an empty line is dropped. No other character is added, dropped or changed: the no-break
  spaces inside a line, the non-breaking hyphens, the superscripts as plain letters, the footnote
  calls «[1]» and the footnotes at the end all stay;
- **the one thing the reader writes itself**: an item of an ordered list opens with the number the
  browser draws for it («3.» and a space; «c.», «iii.» for lettered and roman lists), because a
  paragraph of a separate opinion is cited by that number and the bytes do not hold it. (Amended
  after the review: the number is the browser's in every case, from `type`, `start`, `reversed` and
  an item's own `value` and `type`, read as HTML reads them; a kind no browser knows is numbered in
  figures; an item with no words of its own, as the row numbers of a table of joined applications,
  is its number alone.) A bullet is a sign and is not written; no stylesheet is applied, so a
  heading typed in mixed case and shown in capitals keeps its letters;
- a body with no «JUDGMENT» or «ARRÊT» on its cover is not a judgment (an error page, a challenge):
  refused, never read as the Court's reasons.

**The blocks.** `epigrafe`: the cover and the composition, up to the first heading of §2.4.
`motivazione`: from there to the operative heading. `dispositivo`: from «FOR THESE REASONS» / «PAR
CES MOTIFS» to the end, so the signatures, the separate opinions, the annexes and the footnotes
are in it. A fourth block for the opinions would read better; it can be cut later without moving
an anchor, because the projection is the blocks joined and a boundary between two blocks is not a
character (root rule 23). It is left out now because every reader of a decision (the web, the
server's anchors, the MCP server) knows three blocks.

**Attributes.** `data_decisione` (the identity's `data`), `sezione` (`grande`, `I`…`V`,
`plenaria`), `tipo` (`sentenza`), `ecli`, `parti` (the case name in the form of §3.2),
`cause_riunite` (every application, «43517/09», when more than one) and a new one, `lingua_testo`
(`en` or `fr`), which the page needs to say what language it shows and to mark the text for the
browser.

**Source.** `fonte.nome` «Corte europea dei diritti dell'uomo — HUDOC»; `fonte.licenza` «© ECHR-CEDH
— riproduzione consentita citando la fonte, a titolo gratuito, per informazione e formazione»;
`fonte.url` the document's page on HUDOC.

### 3.4 One reference, one outcome

| The reference | HUDOC holds | Outcome |
| --- | --- | --- |
| number, year, date | a judgment of that day | `trovata` |
| number, year, date | judgments, none of that day: one | `non_trovata`, with that one as `suggerimento` |
| number, year, date | judgments, none of that day: several | `ambigua`, the candidates with date and formation |
| number, year | one judgment | `trovata` |
| number, year | several | `ambigua` |
| any | no judgment in English or French | `non_trovata` (`inesistente`) |
| any | the site unreachable, refusing, or answering something the reader does not recognise | `fonte_non_raggiungibile` (`hudoc`) |

A judgment found whose text cannot be read is `trovata` with `testo: {}` and the notice
`testo_non_disponibile`, kept a day, as for every court.

Caches, in the decision namespaces: what an application lists, a day (a new judgment on the same
application appears); a judgment with its text, thirty days; nothing found, as the other readers.
The keys carry a version (`hudoc:v1:…`) raised for a change of shape only.

### 3.5 Asking HUDOC

- `hudoc.echr.coe.int` enters the egress allow-list.
- One request at a time across the process, at least a second apart, one attempt each (no retry),
  under `USER_AGENT`.
- **A 403 or a 429 stops the reader**: no request to HUDOC for thirty minutes, and every lookup in
  that time answers `fonte_non_raggiungibile` at once. Decisions already read keep being served
  from the cache.
- A lookup is two requests (three for the correction of §3.3); a decision read once costs none for
  thirty days.
- The risk to say plainly: the site sits behind a content delivery network that already rewrites
  its pages. If it starts challenging servers, the reader stops working whole, the search included,
  and the fallback is then a link to HUDOC built from the citation, with nothing verified. There is
  no second source for the Court's texts.

### 3.6 Where it enters

- **Contract** (lexcraft-contracts, a minor: additions and the correction of a `proposed` value):
  three decisions in `golden.json` (a Chamber judgment on joined applications, a Grand Chamber
  judgment, an application with two judgments), the citations of §3.2 in `decision_citations` and
  `decision_citations_in_text`, the keys in `decision-keys.json`.
- **Python API**: the reader, `corte_edu` in `model.py` (`data` in `Identity` and `Reference`), the
  resolver, the citation parser, `/fetch_decision` and `/parse_decision` unchanged in shape.
- **Server**: `corte_edu`, `data` and the sanitised `parti` in the `sentenza` item schema (the name's four rules: §3.2), the key
  reader and the citation, so that `POST /dossiers/:id/decisions`, and through it `omnilex_aggiungi_sentenze_dossier`,
  stores it; the places that rebuild an entry from closed values (trash, Forum proposals, published
  environments) learn it in the same change. No migration: the item's content is JSON.
- **MCP server**: a change only if it holds a list of courts of its own; checked in its pull request.
- **MERL-T** reads decisions from the dossier by key: it must show a key it does not know as it is
  or refuse it clearly, never drop it (the contract's rule for a repository that is behind).
- **Web** («base da rifinire»): the citation in the search box and ⌘K, the page of the decision with
  the Italian label over the original text and a line saying which language it is, links from
  texts, the row in a dossier, the Court among the sources in `credits.ts`.

### 3.7 The freeze

The reader's projection (the blocks stripped at their edges, joined, every `\n` removed) enters
`tests/test_decisions_text_frozen.py` from the first pull request: synthetic bodies written for the
test (the markup of §2.4: spans, `<br>`, a table, an ordered list with `start`, a footnote, the
injected script) with their SHA-256 and length in `fixtures/decisions/frozen_projections.json`, and
real judgments in the `_local` twin, never committed. From then on a change of the reader that
moves a hash is a bug of the reader.

## 4. Not in this round

### 4.1 Decisions

Decisions on admissibility («dec.») are the same kind of document on HUDOC (`HEDEC`, `HFDEC`) and
would be read by the same reader. They are left out to keep the first round to what was asked, and
because their citation and their label are one more thing to decide. A citation that finds only a
decision answers `non_trovata`.

### 4.2 «Giurisprudenza» under the articles of the Convention

The search is possible (§2.7). What is missing is the article: VisuaLex does not read the
Convention as an act, so there is no page of «art. 8 CEDU» to put a block under. Reading it needs a
decision of its own: the Convention's authentic texts are English and French, and the Italian one
is the translation published with the ratification law (l. 848/1955). Until then the block has
nowhere to live; the search is one function away in the reader when it does.

### 4.3 Other things left for later

- The other official language of a judgment delivered in both: one text per identity, because the
  anchors of notes and highlights count its characters. A second language would be a second text
  with its own anchors.
- A search by case name alone.
- A fourth block for the separate opinions (§3.3).

## 5. Questions for the owner

**Answered on 12 December 2026** (the owner's decisions page, relayed by a work session):

- Q1 and Q3 (G-744): «Confermo entrambe» — the identity of §3.1 and the language of §3.3.
  The identity and the address are now `decided` in the golden file; the labels stay `proposed`.
- Q4 (G-743): «Sì, con i numeri», with the note «calcola che si può anche migrare, le note sono
  tutte di test»: the reader writes the numbers of an ordered list as a browser draws them (§3.3);
  the frozen projections hold them from the reader's first pull request, and no note had to move.
- Q5 (G-746): «Sì, in un giro dopo» — the Convention as an act, in a later round.
- Q6 (G-747): «Sì» — decisions on admissibility, in a second round.
- Q2 (G-745, the case's name in a dossier's row): «Sì, aggiungi il nome della causa» — §3.2, with
  the four rules that keep the name the source's.

The questions as they were asked:

None blocks the work; each has the cheapest reversible choice taken above.

1. **The identity**: application number and date of the judgment, the ECLI as an attribute (§3.1).
   It is what a citation carries; the ECLI encodes the same two things.
2. **The citation** of §3.2, «Corte EDU, sez. II, sent. 8 gennaio 2013, Torreggiani e altri c.
   Italia, ric. n. 43517/09 e altri»: with the case's name, which the server takes from the source
   (answered, G-745).
3. **The language**: the version first published, which is the language the judgment was delivered
   in; the Registry's later English or French version is never shown in its place (§3.3).
4. **The numbers of an ordered list** written by the reader as a browser draws them (§3.3), the
   one place where it adds characters. The alternative is paragraphs of a separate opinion, and
   points of an operative part, with no number. To be said before the core's pull request merges:
   from then on the text is frozen.
5. **The Convention as an act**, and with it the block of §4.2: wanted, and from which text?
6. **Decisions** (§4.1): in a second round?

## 6. Pull requests

1. This document (docs only).
2. lexcraft-contracts: the golden file's additions.
3. Core: the reader, the route, the parser, the server, the submodule moved, the freeze test.
4. lexcraft-mcp, only if it needs a change.
5. lexcraft-web: the base, «base da rifinire (Luca)».
