# Work: a practice's documents, the editor's drafts, templates

## The encrypted store, imports, downloads

A practice's documents (B2, `docs/superpowers/specs/2026-12-07-work-documents-design.md`, G-696…G-699; plan
`docs/superpowers/plans/2026-12-08-work-documents.md`; `service/documents.ts`, `src/work/documents/`). Two local
tables, `WorkDocument` and `WorkDocumentVersion`; **the bytes are in the encrypted store** (`documents/store.ts`,
`<data folder>/work-files/`, `WORK_FILES_DIR` and `WORK_FILES_KEY`, the key derived from the database's in
`src/local/main.ts` with a label of its own): one file per version named by its id, its own key wrapped in
`wrappedKey`, the id as AAD. Never in the database, never in `PraticaFile` (G-665), never in the practice folder
(G-697). A file is written **before** its rows and outside any transaction (the one connection is not held while
100 MB are encrypted), and removed if the rows are not written; a download is read after its transaction too.
**Always a download** (`router.ts`): `application/octet-stream`, `attachment`, `nosniff`, `sandbox` CSP, whatever
the file is, since the app's pages share this server's origin. A name and a folder are labels
(`documents/files.ts`: `cleanFileName`, `cleanFolder`); nothing on the disk is named after them. `type` is from the
extension and is a label; `preview` is from the first bytes, at import (PDF, PNG, JPEG, GIF, WebP within 40
megapixels; never SVG). `/documents` (100 a page, the newest date first; `type` filters the page's own rows).
A new version is numbered after the highest the document ever had; a document is deleted for good only from the
trash (rows first, files after); the change log never holds a document's name or folder (`logDocument`), since it
has no key to find a deleted document's rows by. The orphans' sweep (`documents/sweep.ts`) runs once per launch
after the one-time steps (`src/local/main.ts`) and removes a store file no version names, or a `.tmp`, older than
a day.

### The Word preview

The Word preview (`documents/wordPreview.ts`, `GET /documents/:id/preview`) **builds** its HTML from its own tags
around escaped text (paragraphs, headings, bold, italic, underline, lists, tables with spans); nothing of the
file's markup is passed through, so there is nothing to filter. It reads the part in **one linear pass, tag by
tag with `indexOf`**, never a regular expression over the body: unclosed tags make such an expression quadratic
and blind to its deadline (attack review). Bounds: 20 MB of file, 50 MB inflated
(`zipEntry` of `src/pratica/docText.ts`, now taking a bound), 5 MB of HTML, a deadline. PDF and images are the
page's to draw from `/content`.

### A document's text, and files coming in, for the lawyer's AI application

A document's text for the lawyer's AI application (G-716; `GET /documents/:id/text`, 50,000 characters a part) is
**read in a worker thread** (`documents/text.ts`, `textWorker.ts`): a counterparty's file may hang a parser, and the
server's thread serves the window. The thread gets one file and no environment (the store's key is in it), and is
stopped after 30 s or 512 MB. `build:local` bundles it as `document-text.cjs` beside `main.cjs`; without that bundle
(`tsx`, the tests) the text is read in place. In a bundle pdf.js cannot import its own worker: `textWorker.ts` hands
it over. The AI applications' channel (`src/local/mcp.ts`) serves this route, the list and the card, never
`/content`, `/preview`, Work's upload routes or the deletion for good. **A file comes in through it only by the
lawyer's yes** (G-726; `src/local/mcpFiles.ts`, `mcpFilePath.ts`): the application names a path, the shell asks him in
its own dialog with the real path, and only then is the file opened. The application is answered before the disk is
looked at, and «not imported» is one answer whatever the reason (not there, never importable, a no, a silence): do
not add a reason to it, nor a check of the disk before the 202. The event keeps the action, never the path.

## The editor's drafts, versions and annotated copies

The document editor's drafts, versions and annotated copies (editor spec `docs/superpowers/specs/2026-12-14-work-document-editor-design.md`,
G-794…G-797, PR 3; plan `docs/superpowers/plans/2026-12-14-work-document-editor-drafts.md`; `service/documentDrafts.ts`,
`documents/recoverDrafts.ts`, `documents/limit.ts`). `WorkDocumentDraft`: **one draft per document**, whoever edits it
(`@@unique([documentId])`), its file in the store under the row's id, **a new id at every save** (the new file first, the row
moves in one transaction, the old file last); never mirrored, never logged, no event (a save is no change of the document).
One editor at a time: `session` holds it for two minutes (`heldUntil`), renewed by a save and by `POST …/draft/hold`; another
session opens it read-only (`Editing.heldBy`) and takes it only by a save after the hold expired; a save after it was taken is
409 `document_held`. A commit re-seals the file under the new version's id with its facts and writes the version, the document's
`version` and the draft's removal in one transaction, the draft's file after; if the document moved meanwhile the note begins
«Da vN»; it is recorded as `document_version_added` and logged as a version is.

### Which editor opens a version; annotated copies

`editorOf` (`documents/files.ts`) says which
editor opens a version: a PDF by its first bytes, a Word file by its bytes or by `.docx/.doc/.odt/.rtf`, **never** `.p7m`, `.tsd`,
`.m7m` or anything else (409 `document_not_editable`). **An original PDF is never written by the editor** (a PDF that is not an
annotated copy, `madeBy` other than `annotations`: 409 `document_original`, the body naming its copy): `POST
…/annotated-copy` makes a document of its own, `madeBy = annotations`, whose version 1 is the original version's exact bytes
re-sealed (`source = copy`), unique by `(copyOfId, copyOfNumber, madeBy)`; a copy in the trash is 409 `document_copy_trashed`
and never replaced. The two refusals that name a copy answer a fourth key, `copy`, built by the route (`CopyRefusal`).

### Drafts in the trash, at launch and in an export

A document
in the trash keeps its draft; `editing` refuses it (404); deleting it for good removes the draft's file with the versions'. At
every launch, behind the one-time steps' gate and **before** the sweep, `recoverDrafts` turns every draft of a live document into a
version (`editor-recovered`, «Salvata alla riapertura dell'app»); it leaves alone a draft saved again since it listed them (an editor opened
meanwhile). The sweep counts a draft's id as named. The store flushes a file and its rename to the disk before the row is
committed, since the old draft's file goes right after (`documents/store.ts`; `tests/local/draftsCrash.test.ts` kills the server
amid the saves). «Esporta tutto» carries the drafts (`D-<n>-bozza.<ext>`, format version 2; an archive of version 1 is read as one
with none), and a draft's file replaced while an export runs goes only when it ends (`archive/lock.ts`, `afterArchive`): every
removal of a file by a draft's writes or a deletion for good passes there (`dropFile`).

### The order of a session's writes; the length limits

A session numbers its writes (`seq`,
`documents/draftOrder.ts`) and a late one is 409 `document_draft_superseded`; a draft another session never named, or that a file of
another kind is about to cover, becomes a version first (spec §2.6): no text is put aside unseen. `GET …/editing?session=` tells the editor's own hold from another's (a page reloaded). `actType` (PATCH, closed
list) and the proceeding's value give `Editing.limit` (`documents/limit.ts`: 80,000 / 50,000 / 10,000 characters; applies below
EUR 500,000, unknown with no proceeding, no value or an indeterminable one); nothing is ever blocked. Tests:
`tests/work/documentDrafts.test.ts`.

## Document templates

Document templates (B4, spec `docs/superpowers/specs/2026-12-10-work-document-templates-design.md`):
`service/documentTemplates.ts` (the firm's), `service/templateUse.ts` (the app's, preview, document, copy, export),
`service/letterhead.ts`, `src/work/templates/`. A template's text is a tree of our own (`templates/body.ts`): every node,
mark and key is checked on the way in, and what is beyond them is refused, never dropped in silence nor stored. A new
node goes in that schema, in `contract.ts`, in the Word writer (`templates/docx.ts`) and in the editor together. The
fields are the closed list of `templates/fields.ts`, each read from one named place (`templates/values.ts`): no note,
outcome, rate, fee or computed term is ever in it. A value goes in as text and is not read again (`templates/fill.ts`);
what is missing is written «[manca: …]», in yellow. The app's own templates are `templates/builtin/`, each with its
source, licence and norms; `approvedOn` is set only on the owner's words, and until then the document says so.
`WorkDocumentVersion`'s `templateId`, `templateKey` and `templateNumber` are plain columns, emptied by the service: a
relation would rebuild the table that holds every file's key. An export looks for what this computer knows
(`templates/known.ts`). `tests/work/templateBody.test.ts` and `templateDocx.test.ts` (pure),
`documentTemplates.test.ts` and `templateUse.test.ts`.
