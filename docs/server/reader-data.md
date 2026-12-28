# Notes, highlights, bookmarks, quick norms, saved-norm watcher, search history

## Bookmarks and folders

Deleting a bookmark never deletes the notes and highlights linked to it (`bookmarkId`, `onDelete: SetNull` on both):
they stay, unlinked. Deleting a folder deletes its subfolders, and leaves every bookmark in them without a folder
(`tests/bookmarkDelete.test.ts`).

## Quick norms and aliases

**QuickNorm / CustomAlias**: full CRUD, plus a dedicated `POST /:id/use` per
entity (see gotcha 19). `CustomAlias` carries `@@unique([userId, trigger])`;
the controller maps Prisma P2002 to 409.

## A highlight's range can change in place

**A highlight's range can change in place** (G-417): `PUT /highlights/:id`
takes `color` and `note` as before, and the range whole — `startOffset`, `endOffset` and `text`, all three or none,
`endOffset > startOffset` and `endOffset - startOffset` the text's length in UTF-16 units (as the web creates one),
else 400; not checked against the source's text, as a new highlight's is not. The row stays the same: its id, its
owner (the check is unchanged: the user's own rows with no connection, else 404) and its first author
(`originalAuthorId`, `sourceSuggestionId`, gotcha 21 of the web), so the web's highlighter can shrink a highlight taken
from the Forum when it cuts a piece out of it (A4) instead of recreating it without its author. Other keys (the owner,
the attribution, `kind`, an assistant's columns) are dropped by the schema, never written. Offsets are 0 to
2,147,483,647 (the column's integer), in `POST` too. `PUT`'s answer carries `originalAuthor` as `GET /highlights`
does. `tests/highlightsUpdate.test.ts`.

## A part of a highlight cut in the middle keeps its author

**A part of a highlight cut in the middle keeps its author** (G-418): the
first part shrinks in place (`PUT`, above), the second is `POST /highlights` with `splitFrom`, the id of the highlight
cut, and takes its `originalAuthorId` and `sourceSuggestionId` (both halves of the attribution contract). Only the
user's own highlight with no connection, on the same `normaKey`: an unknown one or another user's is a 404 (the same
answer, as `PUT` and `DELETE`), another text or a value that is not an id a 400 — refused, never ignored, so no part
is made quietly without its author. The attribution is never taken from the body. When what it names goes between
the read and the create (the author's account deleted, the Forum copy's suggestions removed: P2003), it is read again
and the part created once more. A part's answer carries `originalAuthor`; a `POST` without `splitFrom` (or with it
null) is answered as before. The range is not required to lie inside the cut highlight's, which the web may shrink
first. `tests/highlightsSplit.test.ts`.

## No mark on an authority's measure yet

A note, a highlight or a gloss on a measure of the Garante's or of CONSOB (a key that begins with `garante_privacy:` or
`consob:`, `norms/markKeys.ts`) is refused with a 400 and its sentence, on the notes', the highlights' and the glosses'
routes and when a Forum suggestion is taken (it stays pending); a study import leaves it out and counts it. The
desktop app's «Importa tutto» alone gives every row back as it was. Such a mark
is held by its context and its text's fingerprint, which have no columns yet: stored without them it could not be found
again once the authority changes the page (`docs/superpowers/specs/2026-12-28-marks-on-every-act-design.md` §4). The
migration that adds them lifts the refusal for the Garante's pages, whose key is the web document's
(`garante_privacy:docweb:<n>`, `conventions/sources/mark-keys.json`); CONSOB's stay refused until a step of their own.

## No bulk delete of notes or highlights

**No bulk delete of notes or highlights**: `DELETE /annotations` and `DELETE /highlights`
(one request that wipes all of a user's notes, for good) do not exist and are not to come back (spec
`2026-10-13-environments-into-forum`, D10).
Notes and highlights are deleted one at a time.

## Searching one's own notes and highlights

**`POST /annotations/search`** (G-877; `src/notes/`, `controllers/ownNotesController.ts`): the caller's own notes and
highlights, on norms and decisions, newest first; `{ words?, limit?, cursor? }` → `{ items, next }`. `words` (200
characters at most, 12 words read) keeps the rows where every word begins a word of the note or of the passage it is
written on, with no case and no accents; without it, all of them. An assistant's marks are left out, as in `GET
/highlights`, and a highlight's `note` is not looked in: the web never shows it.

- **A POST that writes nothing**: the words may name a client, and an address is written in the ingress's log. It is not
  in `delegatedRoutes.ts`, so no connected application reaches it. 120 a minute per user, on top of the general limits.
- **Compared in the server, not in SQL**: Postgres and the desktop app's SQLite do not fold accents alike. No pattern is
  ever made of the words, and a text is read once, word by word (`matchWords.ts`; its test holds the time to the length).
- **Two at a time per person** (`searchTurns.ts`), six waiting, the rest refused with a 429: the count a minute does not
  stop them from starting together. One whose caller has gone ends at its next step.
- **Bounded**: 5 texts in memory at a time, a pause for the other requests every 100,000 characters, and a request stops
  after 2,000 rows or, at the row that passes it, a million characters. A page may
  then hold fewer rows than asked, or none, and still have a `next`: only `next: null` is the end.
- A row gives a piece of its text (220 characters) and where the words are in it, never the whole text; what it is on is
  the stored `normaKey`, which the web reads back (`ownNoteTarget.ts` there).

`tests/ownNotesSearch.test.ts` (on both databases), `tests/notesMatchWords.test.ts`.

## Saved-norm change tracking

**Saved-norm change tracking** (`routes/notifications.ts`, all behind
`authenticate`): `POST /notifications/normas/check` — the reader registers
`{normaKey, normaData: {norma_data, article_text}}` (Zod, 2 MB cap on the
text) — plus `GET /notifications/normas`, `GET …/unread-count`,
`POST …/mark-read`. One `NormaWatch` row per `(userId, normaKey)` holds
the last snapshot; a `NormaChangeNotification` is written when the
**text** differs in the anchors' projection (a change of `\n` alone is none). `compareNormaSnapshots` in `utils/normaWatcher.ts` is
the one definition of "changed" for both writers of those rows (this
endpoint and the background watcher): compare anything but `article_text`
and the two ping-pong false notifications forever, because each stores
`norma_data` in its own shape. A stored snapshot with no text
(metadata-only, from before this contract) is a `baseline`: the snapshot
is replaced and nothing is notified. A text the API marks `text_source:
"akn"` (the AKN export served when Normattiva's HTML could not be read, scan
A.7) is neither compared nor stored, by either writer: the endpoint takes the
field, and for a client that does not send it (today's web) reads the
export's «### » heading, which the HTML extractor never writes.

### The background watcher

**`utils/normaWatcher.ts`** — started from `index.ts`. Every
`NORMA_WATCH_INTERVAL_MS` (6 h, floor 1 min) it refetches up to 100
watches through the Python API — `LEGAL_API_URL` is the **base** URL,
`/fetch_article_text` is appended — and notifies on a text change.
`NORMA_WATCH_ENABLED=false` turns it off. A malformed answer (no
`norma_data`, empty text) or an AKN fallback text (`text_source: "akn"`) is a no-op, never a fallback to the stored data.
A run that fails outright (database unreachable as it starts) is logged by
the scheduler.

## Search history

**Search history** (`controllers/historyController.ts`, `/api/history`): a row is a
norm (`act_type`) or a court decision (`decision_key`), never both and never neither: the
`search_history_one_kind` CHECK (migration `20261015100000`, not in Prisma's model) holds it
and `parseHistory` answers the Italian 400s first. A decision key must read back through
`norms/decisionKey.ts` (`readDecisionKey`). The five-minute de-duplication runs per kind
(by key for a decision). Responses carry `decision_key` and a nullable `act_type`.
