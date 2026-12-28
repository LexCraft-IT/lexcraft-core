# Marks on every act a search opens — Design

**Status:** approved on 28 December 2026 (G-885, with the three refinements of §7; answers A, B and C in §10, G-886).
Nothing is built yet. The Garante's text is frozen since 28 December 2026 (root rule 23), after the
readings of question B. It follows
`2026-12-12-authorities-soft-law-design.md` (§4, §7 and §11, step 6), which left marks for later.

## The owner's words

- G-871 (22 December 2026): «voglio che ogni tipo di atto che si apra dalla ricerca possa essere anche
  evidenziabile e annotabile e glossabile».
- G-883 (28 December 2026), relayed by the orchestrator: one large job, starting from the Garante's guidelines.
- G-869: a guideline opens on its own text, with the measure that adopts it folded above.
- G-870: the Garante first, then the EDPB. G-868: the Garante's PDFs are read, on request only.

## 1. Goal

Every act a search opens can be highlighted, annotated and glossed on one reading surface. First the Garante's
measures and guidelines, then CONSOB, the recitals (already designed: `2026-11-17-eu-recitals-design.md`), the
Massimario. Articles and decisions keep today's behaviour, with their tests unchanged.

Outside this design: marks on the text of a norm at a past date (the key holds no version), on a ruling's
abstract with no page of its own, the PDFs' reader, the EDPB, saving a part of an act (a design of its own).

## 2. What was measured

On 25 December 2026, on the pages already at hand (three real Garante pages, one of CONSOB, synthetic ones).
Nothing was read from the sites.

| Check | Result |
|---|---|
| Today's reader against five earlier versions, same page | the same text, 25 of 25 |
| The portal adds a link above the text, at every place it can | the text is unmoved in 37 cases of 45: it moves on documents with no register line |
| The decisions' renderer draws a mark on the right words | 1,000 of 1,000 |
| A mark found again by its exact words and 32 characters on each side, after five simulated edits | 4,430 of 4,500, none in a wrong place; those lost are passages the text repeats |
| The same, when every space or every line end changes | 1,698 of 1,800; not every position could be checked |

CONSOB: one real page, the same text in every version of the reader; no edit was simulated on it.

So **the reader is stable and the source's page is not**. Offset and words, enough for a court's decision, do not
hold a mark on an authority's page. How often the Garante really changes a page is not known: the edits are
simulated, and the pages are read again under question B.

## 3. The key

**A mark belongs to the page its text was read from, never to the measure's identity.** Two Garante pages can bear
one register number and one day, with one identity and two texts (30 March 2023, n. 112).

| Act | Key of its marks |
|---|---|
| Garante | `garante_privacy:docweb:<n>` |
| CONSOB | `consob:pagina:<page>` |
| Recital | its identity, `celex:<CELEX>~rct<N>` (already designed) |
| Massimario | decided with its own step: how an archive's rebuild changes the text is not known yet |

- On the wire it is written as a decision's: `<key>::art::`, no article.
- It is taken from the **answer** (`attributi.docweb`, `attributi.pagina`): a reference by number and year opens the same
  marks as one by web document. Only when there is no answer it is the page the request or the dossier entry names (§5).
- A dossier entry always keeps the web document (Garante) or the page (CONSOB) of the measure, or its marks could not be
  found from it. An entry saved without one gets it the next time its measure is read; until then the export says that
  the entry's marks could not be looked for.
- The dossier item keeps its own identity key. For a document with no number the two are the same string, and the
  same page.
- The key space is one file of the contract, `sources/mark-keys.json`: every kind of act, its key read back, the keys
  refused. The server and the web are tested against it.

## 4. What is stored with a mark

Today a highlight or a note keeps its key, its words, its offset (and a highlight's end), its colour or its note. A
gloss already keeps, besides, 32 characters on each side and the text's SHA-256. **A mark on an authority's act keeps
the same three things a gloss does:**

| Column (highlights and annotations) | What | On articles and decisions |
|---|---|---|
| `context_before` | up to 32 UTF-16 units before the words, in the projection | null, as every row of today |
| `context_after` | up to 32 after | null |
| `text_hash` | SHA-256 of the projection the mark was made on | null |

- They cannot be rebuilt later: a mark saved without them is held by its offset alone. They are therefore stored from
  the first mark, **whatever the answer to question A**.
- The rule is for **anchored** marks on the Garante's keys. A free note, on the whole measure, needs none. **Until
  CONSOB's own step the server refuses marks and glosses on its keys**, free notes included. The recitals follow their own design until their step decides it.
- The server refuses an anchored mark on these keys without all three, or with a malformed key. It does not check them
  against the text, as today.
- **A change of range rewrites everything.** The highlighter shrinks and splits a highlight on the same row: words,
  offsets, context and hash are then written together, from the text on screen, and on these keys the server refuses a
  range without them. The same for a note whose anchor is changed.
- **They travel wherever a mark does:** the account's export, «Esporta tutto» and its import, a practice's folder, the
  published environments, the Forum's suggestions, the study import, the trash (an assistant's marks), the desktop app's database. Several of these rebuild
  a mark from a closed list of fields and would drop the new ones without a word: each has a test.
- **No side door.** In a study import or a recovered environment, an anchored mark on these keys without all three is left
  out and counted in the answer; the rest goes in. A Forum suggestion's entry is refused with a sentence and stays
  pending, as a highlight with no position is today. The import of «Esporta tutto» gives a person's data back, so it
  restores every row as it was, and §5 lists an incomplete one. Two marks are the same only if their hash is too.
- A migration, additive: three nullable columns on two tables, and the same on the local schema. **To be reserved.**

## 5. Opening a text again

| The text | The mark |
|---|---|
| Same hash | Drawn at its offset, as today |
| Another hash, words and context found exactly and only once in the whole text, at the offset or elsewhere | Drawn there (question A) |
| Another hash, words and context found more than once, one of them at the offset too | Listed: a repeated passage may have taken the place of the one marked |
| A mark with a context or the hash missing (null; an empty context, at an edge of the text, is not missing) | Listed, never drawn by its offset |
| No text: the source is down, the page was withdrawn or is empty | Every mark listed with its words and its note, as on a decision with no text. With neither web document nor page known, the page says the marks cannot be shown now |
| Anything else | Listed under the text, «Non ritrovate nel testo attuale», with its words and its note |

- «Exactly» is every character, spaces included. The glosses' own matching is looser (it tolerates spaces and eight
  characters of context, and moves a gloss by itself): it stays for articles and decisions. On a measure a gloss is
  placed by this table (§8).
- With another hash, words that still match at the offset with another context count for nothing: they may be another
  occurrence. The mark is drawn where words and context are found once, if they are, else listed.
- The rule's cases, and its order, are the contract's `contract/measure-marks.json`.
- **A moved mark is not rewritten** by being read. Where it lands is computed at each reading; the row keeps the place and
  the text it was made on, until its owner changes its range (§4). The rule can then be changed, or withdrawn, with nothing to repair.
- Moving a mark answers a change of the **source**. It never licenses a change of our reader: the frozen test binds
  as for decisions.
- Nothing is ever dropped silently: the drawn and the listed together are the stored **anchored** marks, and a test
  says so (a free note is in the notes, as today).

## 6. Where the text begins

*Changed on 28 December 2026, on sixteen real pages: the design first said that a document with no line of the measures'
register begins at its title.* A title can be corrected; the register's line and the Garante's heading are the act's own.

The place is looked for below the page's own «[doc. web n. N]», since the links above it grow. The text begins:

1. at the line of either register, or at the heading «IL GARANTE PER LA PROTEZIONE DEI DATI PERSONALI» in capitals,
   whichever comes first, when it follows the title within two blocks, or no title is found;
2. else at the title: an index, or the document's own words before an act it reproduces, can be marked;
3. else it is the whole page (an FAQ, a translation). No page of this kind was read: it takes no mark until one is.

**In doubt it begins earlier.** A link of the portal's too many in the text can be borne; an act cut short cannot. So a
title found below the act, a signature, a number at the foot of the page, a line far from the title never move the start
down, and of two titles the first counts. What cannot be avoided: where the title is not found (five of the sixteen
pages), a document's own words before an act it reproduces stay above the text; and so does a line or two between the
title and the act.

What is above is shown apart and takes no mark: the links, the number, and in case 1 the title and the note of its
publication. The rule is frozen (root rule 23); if the portal changes what it looks at, §5 holds the marks.

The parts of a page (the adopting measure, the guideline, an English translation at its end) and its headings are
**ranges beside the text**, never a cut of it: correcting one later moves no mark.

## 7. The reading surface

The measure's page keeps its place, its frontispiece and its commands. It gains what a decision's page has: the
selection's popup (highlight, note, gloss, copy), the bar over the text, the signs, «A margine» with the same voices, the
list of the marks not found. No new gesture, no new control.

The text itself keeps the look the measure's page has today. A prototype drawn with the decisions' own component (28
December 2026, invented data) showed three differences, none of them wanted on a measure:

- no «Testo» label over the text: it names a decision's block, and a measure has one text;
- no indent at the left: the text starts at the edge of the heading and the commands above it;
- today's spacing between lines and paragraphs, not the decisions' tighter one, and a line end of the source still
  shown as a line end.

Beside the text «A margine» opens only where there is room, as on a decision: at 1280 px it starts closed, and its button
in the bar opens it.

**Existing components are reused** (the owner, G-885: «riusa i componenti se puoi»): something new is made only where none
serves, and explained to the orchestrator first. One component, not a copy: `DecisionReadingSurface` is split into the common surface (text, marks, margin, bar) and a
decision's own part (blocks, key passages, citations). A measure is a second adapter: key, label, projection, blocks,
renderer. The split comes first and alone, with the decisions' tests unchanged.

**Rule for the future:** a source does not open from the search until it has a key, a frozen text and this surface. A
test lists the kinds the search opens and fails on one with no key, or with no written reason for having none.

## 8. Glosses

The server derives a gloss's target from its key; a key it does not know is taken for an article's. A third target,
`measure`, joins `article` and `decision`: a CHECK and a column in a migration, the same rules as a decision's (no
article, no version), the Forum's lists and links. **A gloss on a measure is placed by §5**, not by today's looser
matching, which moves it on words that are only similar. The nightly check that a shared passage is still in its text
extends to measures only within the Garante's pace: a question for that step, since it reads the site with no reader
asking.

## 9. Risks

- **Frozen for good.** An error of the reader can no longer be corrected by changing characters, nor where a text
  begins. §6 and the real pages came before.
- **Personal data.** Sanctions name people. A mark stores words of the measure, and now 64 characters around them. The
  words of a mark are classed today «non-personal; mirror: yes», while the dossier entry leaves a measure's title out
  because it names people. Proposed: the two contexts are `pseudonymisable; mirror: pseudonymise`, the hash
  `non-personal`. **The class of the words themselves is for the owners to decide with the migration** (question D); the same answer goes for
  `assistant_text`, which holds the same words.
- **Connected AIs.** Once a dossier's measure gives the key of its marks, an AI connected to the desktop app can read the
  user's marks on it, as it does on norms and decisions; online that stays closed.
- **What leaves the account.** On a decision only a mark that still lands may travel to the Forum or to a shared
  environment. That filter knows the decisions' keys alone and would let any mark on a measure pass: it learns these keys,
  and what travels is what §5 draws, not what lands by words and offset alone. Glosses are public: the moderation is
  the decisions'.
- **Withdrawn words.** If the authority removes a name, a mark made on it still holds it in its owner's account: today's
  rule for decisions, unchanged.
- **Two clients.** An older web or MCP client does not send the three fields: the server refuses its anchored marks (§4).
  The desktop app writes to a server of its own, which that refusal does not reach: a release of the app carries the
  core of step 5 or later together with the web of step 7.

## 10. Questions

Asked and relayed by the orchestrator on 28 December 2026.

| | Question | Answer |
|---|---|---|
| A | When the source changes its page, may a mark move by itself? (an exception to rule 23's «no fallback») | G-886, yes: only where words and context are identical and found once; the others are listed, and the stored row is not rewritten |
| B | 26 slow readings of the Garante's site (asked as 27: one page was in both lists), once, to measure the real changes and freeze on real pages | G-886, yes: by day, one at a time, at least 30 seconds apart, through the site's gate and under the program's own name, no PDF. At the first refusal or anti-robot check they stop, with no second attempt |
| C | How long a copy of a guideline is kept (24 hours, G-531) | G-886, yes: 30 days, guidelines only; since G-891 in reserve, after the source is asked again and does not answer. On the server: the desktop app keeps its 24 hours, since a copy on a user's computer cannot be removed from here (the orchestrator's prudent choice, the owner told) |
| D | How the words of a mark are classed for the pseudonymised copy (§9). The class belongs to the column, so the answer holds for articles and decisions too; a rule for measures alone would need columns of its own | **Open.** Recommended: as text to pseudonymise, with their context. No copy is made today: the class is a rule written in the schema and checked by a test, for a mirror still to be built. The migration of step 5 waits for it |
