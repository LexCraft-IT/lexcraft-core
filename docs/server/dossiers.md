# Dossiers: practices gate, caps, notes, moves, a case's act files

## The practices stay in the app: the web session

**The practices stay in the app: the web session** (G-800;
`middleware/practiceGate.ts`; nothing filtered in `LEXCRAFT_MODE=local`). Online the user's own session sees what a
connected application sees: the list holds study dossiers only, and every route under `/api/dossiers/:id` answers a
practice with its own 404. `practiceGate` runs after `authenticate` with no path in `routes/dossiers.ts`, which
`app.ts` mounts on `/api` before the other routers with such routes (the assistant's proposals and passages, the
trash): it reads `baseUrl` + `path` without regard to case and decodes the id, as Express routes it (`/api/Dossiers/
%70…` is that dossier). A new dossier with no kind is `studio`; a body asking for `lavoro` is 403 `practice_in_app`
(`refusePracticeKind`, in the controller). A practice is no target of a move, a restore, a publication or an act's
file (`reachableDossiers` in the query); the tasks and the acts filed under one are left out of every list and
answered 404 (`reachableFiled`); the trash neither lists, restores nor empties a practice or the entries taken from
one (`hiddenTrashEntries`; a dossier trashed before kinds counts as a practice). Nothing is deleted: the rows stay,
unread, and still count in the caps (`dossierCaps`, the 500 acts). `GET /auth/export` keeps them: art. 15 GDPR asks for all the server holds.

## Provenance and the answer's shape

**Provenance and notes** (MCP second round; spec
`docs/superpowers/specs/2026-10-04-mcp-second-round-design.md` §5). Dossiers
and items carry `created_by_client_id`/`_name`: the connected application
that created the row, set by `provenanceFromRequest` from `req.delegation`
and never from a body; answered as `created_by: { clientName } | null`.
Every dossier and item answer goes through `serializeDossier`/`serializeItem`
in `dossierController.ts`: add a field there, not in a route.

## Caps, and many entries in one request

Caps (G-576, `utils/dossierCaps.ts`): 500 dossiers per account, 2,000 entries per
dossier, 10,000 entries in all per account. Every path that creates dossiers or
entries calls `assertDossierRoom` first in its transaction (it locks the account's
row, as the Atti do): create, add an entry, notes, norms, decisions, move, the study
import (and the Forum download and environment recovery through it), a taken
suggestion, and both trash restores. A refusal is 409 with an Italian `detail` that
names the cap and `error` `dossier_limit`, `dossier_items_limit` or
`account_items_limit`. A new creation path must call it too.
`POST /dossiers/:id/items/bulk { items }` (G-595) takes a dossier's entries in one
request: up to 2,000 entries and 8 MB (its own JSON parser in `app.ts`, under the
ingress's 10 MB). One transaction; each entry is checked as `POST /items` checks it
(`prepareItem`), the caps once (`itemRoom`): what fits goes in, in order, the rest is
listed. The answer is `{ entered, total, items, refused: [{ index, error, detail }] }`
with the single route's code and sentence per refused entry (`validationDetail` for a
schema error; `invalid` where the single route answers no code), and each created
entry carries its `index` in the request. It costs one write plus one per 50 entries past the first 50
(`chargeWrites`). Session only.

## Kinds, and the published copy

A dossier has a `kind`, `lavoro` (a practice: it may hold a client's data; the default, and
what every dossier older than the column became) or `studio` (a topic studied: a dossier
taken from a Forum suggestion is one); `POST`/`PUT /dossiers` take it. Each dossier answer
carries `published` — its copy in the Forum (`SharedEnvironment.sourceDossierId`, unique,
`SET NULL`): `{ shared_environment_id, version, is_active, updated_at }` or null; the link is
the owner's alone and never part of the Forum's content. A dossier in the trash keeps its kind,
and its copy stays published, linked again on restore if still the user's and unlinked (spec
`docs/superpowers/specs/2026-10-13-environments-into-forum-design.md`).

## Notes in a dossier

`POST /api/dossiers/:id/notes` `{ text, aboutItemId? }` (user session and
exchanged tokens with `dossier:write`): plain text, 1–4,000 characters; with
`aboutItemId` the note is about a norm entry of the same dossier as a whole
(`about_item_id`, no foreign key), never a passage of its text (root rule 23).
A note moved to another dossier loses its `about_item_id`; a client treats one
that points outside its dossier as a plain note. `PUT /api/dossiers/:id/items/:itemId`
`{ aboutItemId: id | null }` reattaches or detaches a note (only a note; user
session only, the route is not in the delegated table).
`assertArticleOfDossier` is the one check behind both routes.

## Item routes and snapshots are scoped

Dossier item mutations are scoped to their dossier (IDOR fix — keep it that
way when adding item routes). `POST`/`GET /dossiers/:id/snapshots` are
scoped to the owner the same way. Write-only from the UI today ("Snapshot"
in the detail view); there is no restore yet.

## Moving an entry

**`POST /dossiers/:id/items/:itemId/move`** — a move to another dossier is
the row itself changing `dossier_id` and `position` (target max + 1), not an
`addItem` on the target plus a `deleteItem` on the source. Ownership is
checked on **both** dossiers — the target comes from the body, so the URL's
dossier proves nothing about it — and the item is scoped to the source. The
client's `moveToDossier` reverts a refused item into the source at its old
index; leaving it in the target would make every later star or delete there
404, since the server still has the row in the source.

## A case's act files

**A case's act files** (LC50, server part; testing only, no real client files until the volume has a
backup off the host). `routes/praticaFiles.ts`, mounted at `/api/dossiers` before the dossier routes;
the user's session only. `GET /:dossierId/files` (originals with
`versioni`, and `cestino`), `POST /:dossierId/files` and `/:dossierId/files/:fileId/versions` (multipart
`file`; 25 MB a file, 500 MB a case, 2 GB a user, the trash counted; PDF, DOCX, DOC, ODT, RTF, TXT,
JPG, PNG, the extension agreeing with the first bytes, 415 otherwise; 413 over a ceiling),
`GET /:dossierId/files/:fileId/content`, `POST …/trash` and `…/restore` (an original takes its
versions), `DELETE /:dossierId/files/:fileId` (only from the trash: rows and disk), `GET|PUT
/:dossierId/istruzioni { testo }` (Markdown, at most 20,000 characters). Another user's dossier or file
is a 404. `pratica/fileStore.ts`: AES-256-GCM, a random key per file wrapped with `PRATICA_FILES_KEY`
(32 bytes, base64), the file id as AAD of both; the blob at
`PRATICA_FILES_DIR/<userId>/<dossierId>/<fileId>`, the wrapped key in `pratica_files.chiave_cifrata`.
Both read per call: without a valid key the file routes answer 503 (the instructions still work).
A download is decrypted whole and its tag verified before a byte goes out; a tag that fails (the key
changed: there is no rotation) is a 500 that says so. `scripts/datakit` backs up the `pratica_files`
volume with the others; the key is never in a backup. `pratica_file_accessi`
logs each listing, download, deposit, trash, restore and deletion (user, client, file, time; no
foreign key to the file). No table has a foreign key to `dossiers`: a dossier in the trash keeps its
files (unreachable, the owner check finds no dossier) and gets them back on restore;
`purgeTrashEntry` and `sweepExpiredTrash` remove them (`deleteDossierFileRows` in the transaction, `removeDossierDir` after it), and `deleteUserAccount`
removes the user's directory after its transaction. `GET /:dossierId/files/:fileId/text?parte=n` gives the text of a PDF, DOCX, ODT or
TXT in parts of 50,000 characters, **read in a worker thread** (`pratica/textThread.ts`, `textWorker.ts`) that gets the one file
and no environment: two at a time with twenty waiting, three per person (past either, a 503), stopped after 45 s, 512 MB of
JavaScript memory, or when the process grows by 1 GB while files are read. Without the compiled worker (`tsx`, the tests) the
text is read in place. `readPraticaFileContent` is an internal reader no
route calls. `tests/praticaFiles.test.ts`.
**An exchanged MCP token** reaches none of these routes (T170): the practices are the desktop app's. `pratica/docText.ts`: text out of DOCX (`word/document.xml`), ODT (`content.xml`) and TXT,
and a minimal DOCX in, with `node:zlib` only; out of PDF with `pdfjs-dist` (at most 500 pages or 20 s, then the text read so far; no OCR). `tests/praticaFilesMcp.test.ts`.
