# An assistant's proposals: glosses, passages, notes, an entry's text

## Passages are gone, glosses stay

**D7b: passages and notes an assistant proposes, validated by hand; D8: glosses in place of the passages** (spec
`docs/superpowers/specs/2026-10-23-mcp-next-tools-design.md` §8, as its first cut revised it on
25 October 2026; migration `20261027100000_assistant_proposed_marks`; D8: `docs/superpowers/specs/2026-10-29-d8-glosses-design.md`,
migration `20261030100000_assistant_glosses`). **Since D8 no application proposes coloured passages**: highlighting is
the user's gesture (owners, 29 October 2026). `POST /dossiers/:id/items/:itemId/passages` answers **410** with the reason
in Italian, whatever it is sent and with either switch, and reads and stores nothing (kept in the delegated table at one
point, given back, so an application is told in words rather than with a bare 403). The coloured proposals saved before
stay as they are: readable, validatable, movable and removable through the web app's routes below, never converted. Their
colours meant (owner, 25 October 2026) `giallo` the central point, `verde` a condition or a premise, `blu` a definition or
an exception. **A gloss** is a `Highlight` of `kind` `gloss` (every other row is a `mark`): an assistant's note on a
passage, with **no colour** (`color` null; the migration's CHECKs: a mark has a colour and a gloss none; a gloss has a
connection, a state and a shown note that is not empty), anchored by `(startOffset, text)` as every highlight (root rule
23), with the same original position, boundary move and note states as a proposal. The general gloss on a norm is the
dossier note about the whole article (`POST /dossiers/:id/notes` with `aboutItemId`), unchanged.

## The runtime switches

Two runtime switches
(`assistant/switches.ts`, table `app_switches`, a missing row is off, except in the desktop app's local mode, where these two read on, as online (G-839), and a row still wins; `GET /api/features` is public, mounted before every
limiter, and answers `{ assistantPassages, assistantGlosses, lingoCourses, lingoTraces, articleParts }` from five seconds' memory, which an admin's change clears;
an admin switches them with `PUT /api/admin/switches/:key { enabled }`): `assistant_passages` is the web app's side (off,
its routes below answer 404 and the dossier answers carry no state); `assistant_glosses` is the connected application's
side of glosses (off, the glosses route answers 404 and the MCP does not list `lexcraft_glossa_voce`). An entry's text is
behind no switch: it is how an application quotes it verbatim (G-372). The glosses route needs **both** switches (a
gloss written while the web's side is off is one the user could neither see nor remove). The web shows
glosses as cards and on the blocks' signs, never as a coloured mark. `article_parts` (G-387 (a),
spec 2026-10-29): a part of an article Normattiva splits as an entry of its own; on, a reference's comma reaches the
API and the part that holds it is stored (`parte`, below); off, the article is stored as before. Switched on only once
the web opens parts (3c).

## The connected application's side: an entry's text

**The connected application's side** (`routes/assistantPassages.ts`, in the delegated
table): `GET /dossiers/:id/items/:itemId/text?parte=` (`dossier:text`, a point and a page of the
counter `text`) gives a norm's or a decision's text in pages of 20,000 characters cut at a line end,
`in_vigore`, for a norm Normattiva's update notes after `testo` on every page (G-386: `note_aggiornamento`, the Python
API's list, unless the text already holds them, `note_nel_testo`; `avviso_note` «note di aggiornamento non lette:
verificare su Normattiva» when some could not be read; `assistant/entryText.ts` `updateNotesOf`, a malformed note
counted as not read), `avviso_testo_parziale` when the text is one part of an article Normattiva splits («testo
parziale: commi 1-100 di 1364 (diviso in 14 parti)», G-387, `partialNoticeOf`; for a part stored as an entry, the part
served: «commi 701-800 di 1364»; «testo incompleto: …» when the API says words of the article are missing,
`testo_mancante: "testo"`), and the glosses this application proposed still `proposed`, as the model wrote them (`glosse: [{ testo,
nota }]`; never the user's marks, a saved coloured proposal, a state, a comment, an edit or moved boundaries).

### Proposing glosses

`POST /dossiers/:id/items/:itemId/glosses { glosse }` (`dossier:write` **and** `dossier:text`, an exchanged token only;
1–10 glosses `{ testo 15–2000, nota 1–1500 UTF-16 units, prima?, dopo? }`, no colour, two points and one of the counter
`passage` each, the refused ones given back) finds each quote in the text the reader
reads (`assistant/locateQuote.ts`: whitespace runs match whitespace runs or nothing, every other
character as written; `prima`/`dopo` choose among occurrences), stores the projection's own slice at
its offset (root rule 23), and answers one outcome per gloss (`proposta` with its id, or `rifiutata` with the reason; no
text). A gloss repeats only the same application's gloss where the model put it (never another application's: the answer
must not tell what it glossed); a user's mark or a saved coloured proposal on the same words
stays beside it, unread.

### How the text is read

The text is fetched once per call
from the Python API as the web fetches it (a text marked `text_source: "akn"`, scan A.7, is
`TextUnavailable`: anchors in it would not land) (`assistant/entryText.ts`: ports of `buildItemKey`,
`uniqueArticleIdFromNorma`, the body of `fetchArticleForNorma`, `describeVersion`'s `readOnly`,
`decisionProjection`, pinned to cases the web shares, so neither side imports the other:
`tests/assistant/entryText.test.ts` reads `conventions/sources/norm-keys.json`, and
`ruleTwentyThree.test.ts` checks that `conventions/contract/anchors.json` is what the server computes from its
frozen texts (`tests/assistant/anchorsContract.ts`; the web's `anchorsContract.test.ts` draws each passage there);
a part of a split article, `parte` in the content, is read as that part and keyed with one more
segment, `…--1--c701-800` and `1~c701-800`, as the spec says the web writes it from 3c; a part the article no
longer has (Normattiva split it again, G-389 Q3) is a 400 in the API's words, never a 503 to try again; every
reader takes `parte` through `norms/parts.ts` `partOf` (the API's shape, «701-800»); the watcher reads a
watched part as that part; a Forum proposal keeps a `parte` of the form «701-800»; LingoLex anchors and the
MERL-T graph keep the article, one per article, G-389 Q4); a text the reader shows read-only is refused (400), an article or a decision the source says is
not there is a 400, a source that cannot answer now is a 503, an entry changed while its text was read a 409.

## What a proposal is

The dossier's row lock holds at most 30 open proposals per entry, glosses and saved marks together (a mark with no note,
or a note not validated). **A proposal** (a saved coloured mark or a gloss) is a `Highlight` with the connection's mark,
its entry (`dossier_item_id`, no foreign key), where the model put it (`assistant_text`,
`assistant_start_offset`, never changed) and, with a note, the model's original (`assistant_note`,
never changed; `note` is the one shown), its state (`note_state`: `proposed`, `validated`, `review`)
and the review comment (kept after the state changes, for the second cut). The state belongs to the
note: a mark with no note has none. **An assistant's row shows only on its entry, in every state**:
`GET /highlights` and the generic `PUT`/`DELETE /highlights/:id` leave out every row with a
connection, so Study Mode, the Forum, environments and the PDF never receive one.

## The web app's side

**The web app's
side** (`routes/assistantProposals.ts`, session only): `GET …/items/:itemId/proposals` (each with its `kind`; a gloss's
`color` is null), `PUT
…/proposals/:pid/state { state, comment? }` (comment ≤ 500, read only with `review`), `PUT
…/proposals/:pid/note { text }` (stamps the edit and validates; a mark's note may be emptied, a gloss's may not: 400),
`PUT …/proposals/:pid/range {
startOffset, text }` (the user's new boundaries, not checked against the source, as the user's own
highlights; the state never changes) and `DELETE …/proposals/:pid` (for good: the web delays it behind
«Annulla»). A note entry an assistant writes (`POST /dossiers/:id/notes` through an exchanged token)
has the same three states on `dossier_items` (`PUT …/items/:itemId/state`, `PUT …/items/:itemId/text`;
the generic item `PUT` never changes an assistant's note's text or state: the web sends the content back
with a star); the migration made every older one `proposed`, and one in the trash then comes back so. Every
item answer of the user's session carries `assistant_notes` (a norm's or decision's counts by state, glosses included,
for the light on its row) and `assistant_note` (a note entry's state), both null for an exchanged token
and with `assistant_passages` off. The trash takes an entry's proposals and glosses with it (`proposals` in the payload)
and brings them back with their ids, kind and state (a payload stored before D8 has no kind: a mark).
`assistant_note_versions` is for the second cut (the
versions an assistant replaced); nothing writes it yet.

## The scope `dossier:text` and its consent version

The scope `dossier:text` is worded on the
consent page and in «Applicazioni collegate» (`SCOPE_LABELS`): the texts of norms and decisions and, since G-381 (b)
(owners, 29 October 2026), the user's notes, and since LC56 (16 November 2026) the text of the acts uploaded to a
case. **A note's content reaches a connected application only** through a token
with `dossier:text` whose grant was approved with those words: approving a request for `dossier:text` stores
`TEXT_CONSENT_VERSION` (`oauth/config.ts`, now 2) on the grant (`oauth_grants.text_consent_version`), `delegatedAuth`
reads it live into `req.delegation.readsNotes` (version ≥ 1, `NOTES_CONSENT_VERSION`) and `readsActs` (≥ 2: the
act text route answers a lower one 403 «… va ricollegata: il permesso «Leggere i testi» ora comprende anche gli
atti.»), and `serializeItem` answers a note's `content` null otherwise. A norm's
`content` is cut to its identity (`normContentWithoutText`: no `article_text`) when the token or its grant lacks
`dossier:text` (`req.delegation.readsTexts`); a decision's is whole, since it holds no text. The migration gave version 1 to the grants that already held `dossier:text` (G-385,
owners, 29 October 2026: no active users yet); widening the words means raising the version, and a grant with a lower
one reads no note until the user connects again. A grant made before `dossier:text` existed has it only
once the user connects again.
