# Norms, recitals, decisions and measures in a dossier; how the server cites

## Recitals

**Recitals in a dossier** (spec `docs/superpowers/specs/2026-11-17-eu-recitals-design.md` §6, G-538): a
recital of an EU regulation or directive is a `norm` item whose content has the key `considerando`, with no
kind of its own and no migration. The key decides: such a content is checked by `schemas/recitalEntry.ts`
(the act's type, number and date, the recital's number, the web's star; anything else refused,
`numero_articolo` first; cases shared with the web in `conventions/sources/recital-entries.json`) on
`POST /items` and `PUT /items/:itemId`, and titled with its citation («considerando 26, reg. (UE)
2016/679», `norms/recital.ts`); a PUT never turns an article into a recital or back. Every reader of a
`norm` item reads the key (§6.3 of the spec): `citeStoredItem` cites it; `rebuildNormEntry` keeps it for
published content (environments, the study import, the recovery, «Aggiungi ai miei dossier»); Forum
suggestions and course citations refuse it in words; the assistant's text (`RecitalHasNoText`), the
add-by-reference route and the saved-norm watcher leave it out. Marks on a recital use its identity
`celex:32016R0679~rct26` as `normaKey`, with an empty `articleId`.

## Decisions

**Decisions in a dossier**: an item may be `sentenza`: a court decision's
identity and a label, never its text. The courts are the Cassazione, the Corte costituzionale
and the two courts of the Union, named by their case (`norms/euCourts.ts`: a number of at most
four digits, the formation as the source names it, `data_decisione`, `cause_riunite`; design
`docs/superpowers/specs/2026-10-12-decisions-mcp-and-eu-courts-design.md` §3), and the
Consiglio di Stato, the C.G.A.R.S. and the TAR (`norms/adminCourts.ts`: `provvedimento`, the kind,
required and part of the key; a TAR's `sede`, one of the 29 of `conventions/sources/tar-seats.json`,
of which `SEATS` is a copy pinned by `tests/norms/adminCourts.test.ts`; numbers to 99999, years from
1990; design `docs/superpowers/specs/2026-10-12-administrative-courts-design.md`), and the European Court of
Human Rights, below.

### The European Court of Human Rights

The European Court of Human Rights (`norms/eduCourt.ts`: `corte_edu`, `numero` and `anno` the first application's,
`data` the day of the judgment, required and part of the key `corte_edu:43517:2009:2013-01-08`; the
formation, the joined applications as «43517/09»; and the case's name `parti` (G-745), which is the
source's and never a client's: `withoutClientName` drops it from every request and from every entry
rebuilt from someone else's data, `norms/eduSourceName.ts` reads it from the reader's answer when the
single add or an update writes (an update keeps the stored one for the same judgment; the bulk asks
nothing and writes none), `/decisions` takes it from the answer it has already read, and
`eduLabelName` is the one gate: letters, digits, spaces and `. ' ’ - , & ( )`, at most 120
characters, a «c.» between two words, else the name is left out. The label is
«Corte EDU, sez. II, sent. 8 gennaio 2013, Torreggiani e altri c. Italia, ric. n. 43517/09 e altri», the
short one has no name; design `docs/superpowers/specs/2026-12-12-ecthr-reader-design.md` §3.2).

### A decision's content and label

Its content is checked by
`schemas/decisionItem.ts` (unknown keys refused) when an item is added and
when a decision's content is updated; it must stay aligned with the web's
`parseSentenzaContent`, so change both together. The item's `title` follows
`etichetta`, a copy of the decision's citation that every write recomputes on the
server from the identity and the attributes (`withDecisionLabel`, source convention D9),
whatever the client sent; reading writes nothing.

### A Forum proposal's entries are rebuilt

A Forum proposal of a dossier is someone else's data, and its entries end up
cited to the owner (the web, the MCP reads and deletion dialog): every entry is rebuilt
from closed values when the proposal is stored and again when it is taken
(`utils/suggestionEntries.ts`) — a norm through `schemas/normEntry.ts` (an act type the
convention's tables know; an article's suffix one of the printed ordinals, an annex a number,
a Roman numeral or a letter, fixed forms for number, date and version; the
sources' addresses kept only when they are Normattiva's or EUR-Lex's; unknown keys dropped),
a decision through the item schema with its label recomputed. One refused entry refuses the
proposal whole, with an Italian 400 naming the entry, the field and why; nothing applied.

## Measures of the authorities

**Measures of the authorities in a dossier** (design
`docs/superpowers/specs/2026-12-12-authorities-soft-law-design.md` §7): an item may be
`provvedimento`, a measure of the Garante privacy or of CONSOB: its identity and a label, never
its text. `norms/measures.ts` holds the identity (the authority, CONSOB's kind, the date, the
number as a string; a document with no number by what opens it and its day, G-752 and G-753: a
Garante document by its web document number, a CONSOB one by its page and `genere`), the key
(`garante_privacy:2023-03-30:112`, `consob:delibera:2025-07-02:23623`,
`garante_privacy:docweb:1712680`, `consob:pagina:<page>`) and the two labels, pinned to the golden file's `measures` by
`tests/norms/measures.test.ts`; the Python API holds the same identity
(`services/authorities/model.py`). Its content is checked by `schemas/measureItem.ts` (unknown keys
refused) when an item is added and when its content is updated: the identity, the Garante's
`docweb` or CONSOB's `pagina` and `data_pubblicazione`, `etichetta`. **The source's own title is
never stored** (it names the persons a measure concerns, and a dossier's content reaches the
mirror and the MCP dialogs), nor the portal's kind (an open list). `title` follows `etichetta`,
recomputed on every write (`withMeasureLabel`), and `citeStoredItem` cites a stored one from its
identity (`citeStoredMeasure`). The published environments, the Forum proposals
and the courses do not take a `provvedimento` yet: each refuses it in its own words (an
unknown kind of entry); a study import leaves it out and counts it; the assistant's text routes read norms and decisions only. The marks
made on a measure's page: `reader-data.md`.

## Adding norms by reference: `POST /api/dossiers/:id/norms`

**`POST /api/dossiers/:id/norms`** — 1 to 50 references in free text
(`norms/resolveReference.ts`): `parse_query`, then `fetch_norma_data` (the
norm as the reader stores it; the `comma` or `parte` the parser reads is sent
on only while `article_parts` is on, G-387 (a): then «art. 1, comma 773, l.
296/2006» stores part 8, `parte: "701-800"`, an entry apart from its article
(`normIdentity`), cited «art. 1, commi 701-800, l. 27 dicembre 2006, n. 296»;
a comma the article does not have is `does_not_exist` in the API's words. Off,
the article is stored as before), then existence once per act: the
fingerprints for a single-part Normattiva act, the tree's (annex, article)
pairs for an act with annexes, the article's own text for an EU act. Never
the text alone for Normattiva: it answers a missing article with the act's
art. 1 and a 200. A source that fails or answers 429 makes the reference
`unavailable`, never "missing". Outcomes: `added`, `already_present`,
`not_recognised`, `does_not_exist`, `ambiguous`, `unavailable`; the added
ones in one transaction, after the dossier's last item. Each resolved
reference's `display` is its citation (below), never Python's own label
(«Art. 3 — legge» named no act).

## Adding decisions and measures in words: `POST /api/dossiers/:id/decisions`

**`POST /api/dossiers/:id/decisions`** — 1 to 10 court decisions in words
(`norms/resolveDecisions.ts`; design
`docs/superpowers/specs/2026-10-12-decisions-mcp-and-eu-courts-design.md` §2): the Python
API's internal `/parse_decision` reads them in one call, then `/fetch_decision` confirms each,
two at a time, within a 100-second budget for the whole call (`decisionLookup`; the MCP server
waits 120, a cold Corte costituzionale lookup can take 240): past it a lookup is `unavailable`
and nothing is stored for it. `postLegalApi` takes the budget's signal in place of its own
30-second timeout. Outcomes: `added`, `already_present` (by the decision's key, against the
dossier's `sentenza` items and earlier references: `POST /items` itself checks none),
`not_recognised`, `court_not_supported` (with the `court` the words name), `ambiguous` (the
candidates' citations in `detail`, and what to add: the archive, a TAR's seat, the section or the kind; also
one decision alone, when it is of another section than the one named, `sezione_diversa`; the same citations
as a list in `candidates`, which the MCP's one-call dossier names, D8 S1), `does_not_exist` (`non_trovata` with motivo `inesistente`;
a penal suggestion in `detail`), `unavailable` (the source down, a timeout, and `fuori_archivio`
or `anno_parziale`, which the source cannot verify). Each stored decision is what the item
schema admits, labelled by the server; `citation` names it in the answer, and a TAR read at a
seat deduced from its region (D3) says which in `detail` («Sede dedotta dalla regione: Roma.»,
the seat named from the identity, never from the notice's words). The same words may name a
measure of an authority (design 2026-12-12 §7; one route and one MCP tool for both, the owner's
decision of 13 October 2026): `/parse_decision` answers `provvedimento` for it, read before the
authority's name that travels beside it, `/fetch_measure` confirms it at its source, and it is
stored as a `provvedimento` item, told from the ones already kept by its key. One outcome is
the measures' alone, `not_storable`: a document that bears neither a number nor a day (an FAQ),
read and not kept. A measure the source does not show (`non_disponibile`) or could not check
(`non_verificabile`) is `unavailable`, never `does_not_exist`. In the delegated
table with `dossier:write`, two points per reference, the unverified ones given back.

## How the server names a source

**`norms/citation.ts`** and **`norms/decisionCitation.ts`** — how the server names a
source, in the source convention (spec
`docs/superpowers/specs/2026-10-04-source-convention-design.md`, decided by the owner):
`citeArticle` («art. 3, l. 31 dicembre 2012, n. 247», «art. 1284 c.c.», «art. 5, reg. (UE)
2016/679», «art. 6, l. n. 184 del 1983»), `shortNorm` («art. 3 l. 247/2012»), `citeAct` (the
act alone, without the article or the annex, carried as `act_citation` for a reader that
names each act once above its articles; `citeArticle` is built on the same code, so the two
cannot drift), `citeDecision` («Cass. civ., sez. un., sent. 6 dicembre 2024, n. 31310») and
`shortDecision`. Dossier items carry `citeStoredItem` as `citation` — a norm's, a recital's, a
decision's or a measure's, null for anything else — in every dossier answer and in the trash's list, and the
MCP tools pass it on. The tables (`norms/actTypes.ts`) are a copy of the web app's
`utils/sources/actTypes.ts`; the web app, the API and MERL-T write the same words with their
own code. `tests/norms/sourcesGolden.test.ts` pins this copy to
`conventions/sources/golden.json` and the codes table to the API's `map.py`: change the
wording in the golden file and every copy together. A stored decision is cited only from the
values the item schema admits, because the citation reaches the MCP confirmation dialog.
The saved-norm notifications name the norm by its citation (`changeMessage`), the stored key
only when the snapshot names no article.
