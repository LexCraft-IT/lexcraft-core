# Work: the document editor — saving, versions, annotated copies of PDFs, qualified signatures

Status: design, 14 December 2026, on the owner's answers of the same day (G-794…G-797). Desktop app only (local mode).
It extends `2026-12-07-work-documents-design.md` (the «documents spec», B2) and `2026-12-10-work-document-templates-design.md`
(the «templates spec», B4), and changes nothing online. The shell's side is lexcraft-app's; the page's side is
lexcraft-web's; this file is the contract the three meet on.

**State, 22 December 2026.** Done: PR 3 of §13, the server's side of drafts, versions, annotated copies, the kind of act and
its limit. **No page uses it yet**: the app has no document editor (lexcraft-web has the short bar, the sheet and the
counter, used by the templates' editor, which passes the counter nothing). Decided and not scheduled, in this order:

1. The spike (PR 2), first in a headless browser on the local server, then in the app's own window (WKWebView, WebView2). To
   be answered: WordCraft web 0.21.0 (9 December, `wordcraft-web-0.21.0.zip`, 44 MB) opens and saves a `.docx` in
   same-document host mode, `view.focus`, `ui.focusRibbon` and `ui.statusCount` exist there, WebGL2 works where WebGPU does
   not, typing with accents, what stays in `localStorage`, and whether every byte comes from 127.0.0.1.
2. The policy (below), with its attack review.
3. The page for Word (PR 7): the engine fetched at the build with its SHA-256, the bridge, the save every 3-30 s, the hold,
   the recovery on reopening, «Salva come versione», the counter fed by the engine and by `Editing.limit`.
4. The same page for PDFs in their annotated copy (PdfCraft).
5. A trial in the app's window on macOS and Windows before any release.

**The risk of the policy, an estimate made by reading, not by trial: medium.** `'wasm-unsafe-eval'` alone allows compiling
WebAssembly, not `eval` of JavaScript, so it opens little by itself. What weighs more is what it is for: a large third-party
engine, in the same document as every practice, that parses files received from others. A flaw in it, or a poisoned release,
would act with the page's rights: read all of Work through the local server, and write to it. `connect-src 'self'` limits
where it could send anything, but a navigation is not covered by it. The exact version and SHA-256 cover a changed download,
not a flaw. The alternative to weigh first is the engine in a frame of another origin of the local server, which sees only
the one document it is given and keeps the page's policy as it is; the price is a second listener or host name, the
`postMessage` bridge (WordCraft's `?host=parent` answers only a page of its own origin, so it needs a relay) and the window
guard of `src/local/guards.ts` for that origin.

## The owner's answers (14 December, verbatim)

- **G-794**, the editor's bar: «La nostra, corta, con «Tutti i comandi…» per il resto». The bar is drawn by the
  rifinitura work (R11, G-818: the sheet stays white in the dark theme, the bar is short); this design gives it the one
  command that opens all of WordCraft's (§3.3).
- **G-795**, saving: «Di continuo (bozza cifrata) più una versione a ogni chiusura e «Salva come versione» a mano».
- **G-796**, PDFs: «Sì». A PDF that was filed or received is annotated only in a copy; the original is never touched.
- **G-797**, signing: «Subito la qualificata (PAdES/CAdES, smart card o remota)». Not the graphic signature nor the Mac's
  own certificate, which were the proposal.

The decisions it rests on, from the documents spec: **G-697** (a file lives only in the app's encrypted store; nothing
readable stays outside it), **G-621/G-644** (client data never reach LexCraft's servers), **G-613** (encrypted at
rest), **G-698** (100 MB per file), **G-699** (deleted for good only from the trash).

## Where it stops

**Inside:** a Word document (`.docx`) edited in the app with WordCraft, saved continuously as an encrypted draft, made
a version on closing and on «Salva come versione»; a PDF annotated with PdfCraft in a copy that is a document of its
own, linked to the original; «Esporta in PDF» of a Word document as a document made by the app; a qualified signature,
PAdES on a PDF and CAdES (`.p7m`) on any file, with the lawyer's smart card or token, then with a remote signature
through the open CSC standard, no provider chosen (§10.6); the tools that check a signature, a document's integrity and a filing before it is made (§11); the count of characters against the
limit of D.M. 110/2023 (G-819, §7).

**Outside:** filing itself (the PCT envelope, the PEC to the court's address, the receipts), the time stamp
(CAdES-T/PAdES-T), long-term validation (LT/LTA), signing on the web, a signature that is only drawn, the Mac's
keychain certificate, editing a spreadsheet or a presentation, OCR, redaction (it comes with PdfCraft, in a design of
its own: a black box over text leaves the text in the file), comparing two versions.

## Risks first

- **A draft is a client's paper too.** It is stored as a version is: encrypted with a key of its own, under a random
  id, in the store (documents spec §4). Nothing of it is ever written in clear: not on the disk, not in the browser's
  storage, not in a log.
- **The engines run in the page, with the page's rights.** WordCraft and PdfCraft are WebAssembly in the app's own
  document (same-document host mode, `data-host="page"`): any script of the page can drive them, and they can call
  whatever the page can. They are therefore pinned exactly (a release, its SHA-256), built by their upstream and
  checked at our build, and they are served by the local server from the web's files, never from the network. The
  page's policy gains `'wasm-unsafe-eval'` and nothing else (§3.1). They are MIT/Apache-2.0.
- **The browser's storage.** WordCraft keeps its preferences in `localStorage` (`wordcraft.ui`); the spike (§13, PR 2)
  checks that no document name and no content lands in `localStorage`, `IndexedDB` or the cache storage of the
  window, and the page clears the engines' recent lists on close.
- **A PDF from a counterparty is untrusted input** to PdfCraft, as it is to the preview (documents spec §8.2). PdfCraft
  runs with its scripts off; a PDF's JavaScript and its links never run in the app.
- **A signature binds the lawyer.** What is signed must be what the lawyer saw: the server signs only the bytes of a
  stored version, named by document and number; the shell's PIN window names the document, the version, the format and
  the signer before the PIN is typed; and the server checks the signature it gets back before writing anything (§10.4). The PIN never reaches the page, the server or a log: it is typed in the shell's own window
  and goes only to the token.
- **Remote signing sends the hash, never the document** (§10.6). Only a digest of the signed attributes leaves the
  computer, to the provider the lawyer has a contract with; no LexCraft server is on the way.
- **Verification reaches the network** (the EU trusted list, the CA's OCSP or CRL). Those are public services and
  learn which certificate is being checked, never the document. Without the network the verification says what it
  could not check.
- **The database and the store are two things** (documents spec §4): a draft's file is written first, its row after;
  a file with no row is swept at launch, and the sweep counts drafts as named (§2.1).

## 1. What is added

| Table | What a row is |
| --- | --- |
| `WorkDocumentDraft` (new) | The draft of one document being edited: the file the editor last handed over, encrypted, overwritten at every save |
| `WorkDocument` (new columns) | `copyOfId`, `copyOfNumber`, `madeBy`: what document and version it was made from, and how; `actType`: the kind of act, for the limit of D.M. 110/2023 (§7) |
| `WorkDocumentVersion` (new columns) | `source`, `baseNumber`, `signature`: how the version came to be, from which version, and what signature its bytes carry |

One migration of the local fragment (`prisma/local/work.prisma`), reserved in the owners' register (14 December).

### 1.1 `WorkDocumentDraft`

| Field | Type | Class; mirror | Notes |
| --- | --- | --- | --- |
| `id` | uuid | personal; never | Also the name of its file in the store; a new id at every save (the old file is removed after the row moves) |
| `registerId`, `documentId` | uuid | personal; never | **One draft per document** (`@@unique([documentId])`), whoever edits it |
| `memberId` | uuid | personal; never | Whose editing it is; required (the session's member) |
| `baseNumber` | int | personal; never | The version the editing started from |
| `fileName` | text | personal; never | The name the engine gave the file |
| `size` | int | personal; never | ≤ 100 MB, as any file (G-698) |
| `sha256` | text | personal; never | Of the plain file: «Esporta tutto» checks the draft's file against it |
| `wrappedKey` | bytes | personal; never | As a version's |
| `session` | uuid | personal; never | The editor's session that holds it (§2.4) |
| `heldUntil` | datetime | personal; never | The session's hold, renewed at every save and every minute |
| `version`, `createdAt`, `updatedAt` | | as every Work row | |

A draft is never mirrored: it is work in progress, and it becomes a version (which follows the documents spec's rules)
or nothing. Every field is «personal; never», the only class the checker lets stay home. One draft per document, not per member: two members editing one act at once is the confusion versions
exist to avoid, so the second gets it read-only (§2.4).

### 1.2 New columns of `WorkDocument`

| Field | Type | Class; mirror | Notes |
| --- | --- | --- | --- |
| `copyOfId` | uuid? | non-personal; yes | The document it was made from; same practice. Not a relation: it stays when the original is deleted for good |
| `copyOfNumber` | int? | non-personal; yes | That document's version. With `madeBy = annotations`, `@@unique([copyOfId, copyOfNumber, madeBy])`: one annotated copy per version of an original |
| `madeBy` | text? | non-personal; yes | `annotations` (a PDF's annotated copy, §5) or `pdf` (a Word document exported to PDF, §6); null for anything else |
| `actType` | text? | non-personal; yes | §7: `atto-introduttivo`, `memoria`, `note-127-ter`; null: none chosen, no limit shown |

### 1.3 New columns of `WorkDocumentVersion`

| Field | Type | Class; mirror | Notes |
| --- | --- | --- | --- |
| `source` | text? | non-personal; yes | null: imported or uploaded (as today); `editor-close`, `editor-manual`, `editor-recovered` (§2), `copy` (§5), `signature` (§10) |
| `baseNumber` | int? | non-personal; yes | The version it was edited, copied or signed from |
| `signature` | text? | non-personal; yes | `pades`, `cades` or `xades`, read from the bytes when the version is written, whoever wrote it (§11.1); null: none found |

Written once, as every version's field. Versions written before the migration keep `signature` null until they are
verified (§11): no backfill, which would read every client file at launch.

## 2. Saving (G-795)

### 2.1 The three moments

| Moment | What the page does | What the server does |
| --- | --- | --- |
| **Continuously** | When the engine says the document changed (`dirty`), after 3 s without typing and at most every 30 s, it asks the engine to save and sends the bytes it hands over | Overwrites the draft (`PUT /documents/:id/draft`) |
| **On closing** | Leaving the editor (another page, the document's tab closed): a last save, then the commit | Makes the draft a version, `source = editor-close`, and removes the draft |
| **«Salva come versione»** | A last save, then the commit with the lawyer's note | A version, `source = editor-manual`, with the note; a new draft starts at the next change |

- **A version only for a change.** The page sends a draft only after a `dirty` from the engine; a document opened and
  closed without a change leaves no draft and makes no version.
- **How a draft becomes a version.** The commit decrypts the draft and stores it again as a new version, under the
  version's own id and key (the store binds a file to its id), computing `sha256`, `preview`, `pixels` and `signature`
  as an upload does; the version's rows and the draft's removal are one transaction; the draft's file goes after.
- **A closing the page did not see** (the window closed, the app quit, the computer stopped): what reached the draft
  stays; what was typed in the last seconds before it (at most the 3 s of §2.1) was only in the engine's memory and is
  lost, as in any editor that saves continuously. At the next launch, behind the one-time steps' gate and **before the
  orphans' sweep**, every draft of a live document becomes a version, `source = editor-recovered`, with the note
  «Salvata alla riapertura dell'app» (no session survives a launch). The rule «a version at every closing» holds.
- **On the disk before the old one goes.** The store flushes the new file and its rename to the disk, the row is committed
  after (`synchronous=FULL`), and only then the old file is removed: a power cut leaves the draft before or the one after.
- **«Esporta tutto» and «Importa tutto»** carry the drafts, each with its file (archive format version 2); while an export
  runs, a replaced draft's file stays until it ends.
- **The orphans' sweep** (`src/work/documents/sweep.ts`) counts a draft's id as named, as a version's: a draft older
  than a day is never an orphan.
- **What the lawyer sees** (words for the bar; where they sit is the bar's): «Salvato · cifrato sul computer», «Modifiche
  da salvare» while a save is pending, «Non salvato: spazio su disco esaurito» on a 503 (the engine keeps the document
  in memory and the page retries every 30 s), and the current version, «versione 4».

### 2.2 Versions

- The version made from a draft is a new version of the same document (documents spec §2.2) with `baseNumber`, the
  version the editing started from.
- **If the document moved meanwhile** (a version was uploaded by hand while the editor was open): the commit still
  makes a new version on top, and its note begins «Da v3». Versions are never overwritten, so nothing is lost; the page
  says so on the commit's answer.
- The «Versioni» list of a document shows each version's `source` in words: «Importata», «Alla chiusura», «Salvata a
  mano», «Ripresa alla riapertura», «Copia dell'originale», «Firmata».

### 2.3 What the editor opens

Opening a document opens its draft if there is one (the editing goes on where it stopped), else its current version.
The answer says which, and the page says «Bozza non ancora salvata come versione» when it is the draft.

### 2.4 One editor at a time

- A draft is held by one editor session (`session`, `heldUntil` = now + 2 min), renewed at every save and by
  `POST /documents/:id/draft/hold` every 60 s while the editor is open. Another session, of the same member or
  another, that opens the document while the hold stands gets it read-only, with «Aperto in un'altra finestra».
- A hold changes hands only after it expired, that is after its session stopped for two minutes. If that session comes
  back and saves, it gets 409 `document_held`: the page turns read-only, keeps what is in the engine, and offers
  «Esporta una copia»: the ordinary import (`POST /documents`) of the engine's bytes into the same practice and folder,
  named «<name> (copia).<ext>», never an overwrite.

### 2.5 A draft and the trash

- A document in the trash keeps its draft; the editor does not open it; the launch's recovery skips it and makes its
  version when the document is restored and opened.
- Deleting a document for good removes its draft's row with the document's, and the draft's file with the versions'
  files (documents spec G-699).

### 2.6 Nothing written is put aside unseen

- **The session's order.** Each save, commit and discard carries `seq`, higher than the session's last (the time in
  milliseconds will do, and survives a reload). A save that arrives
  or finishes after a later one is refused (409 `document_draft_superseded`), so a late request never brings an old text
  back. The page waits for its last save before a commit: a commit overtakes a save still on its way.
- **The draft it opened.** `Editing.draft` names it. A session that takes over a draft whose hold expired names it (`draft`) and
  goes on with it; one that does not name it never saw that text, which becomes a version first («Bozza salvata prima di
  una modifica successiva»). Another session's draft is discarded only by naming it.
- **A file of another kind over the document** (a PDF, a `.p7m`, uploaded as a version while a Word draft is open): the
  draft becomes a version first, under the new file, which stays the current one, untouched.
- **A draft is of its document's kind**: bytes another editor, or none, would open are refused (409 `document_not_editable`).

## 3. Opening the engines (the page's side, lexcraft-web)

### 3.1 How they are served

- WordCraft's and PdfCraft's web builds (`wordcraft-web-<v>.zip`, `pdfcraft-web-<v>.zip` from their GitHub releases)
  are fetched at the web's build by a script with each archive's version and SHA-256 written in it, as the shell does
  with Node (`fetch-node.mjs`). A mismatch stops the build. They land under `engines/` of the web's build and are
  served by the local server like every file of the web.
- They are loaded only by the editor's page and only in the app (`isLocalMode`); the web online never loads them.
- The local server's page policy (`apps/server/src/local/server.ts`) gains `'wasm-unsafe-eval'` in `script-src`.
  Nothing else: the engines fetch nothing from outside, which the spike checks with the policy on. The policy is the
  whole app's (one document), so `'wasm-unsafe-eval'` holds on every page, not only the editor's; the attack review of
  PR 4 weighs the alternative, the engines in a frame of another origin served by the local server.
- `?author=` is the member's name as the profile says it: the author of comments and tracked changes.

### 3.2 The bridge

Same-document host mode (WordCraft's and PdfCraft's `packaging/web/README.md`): the page gives the engine a canvas with
`data-host="page"`, listens on it for `ready`, `save`, `dirty` and `failed`, and sends `open` with the bytes from
`GET /documents/:id/editing` (§8). Every `save` the engine emits goes to the draft, but an export to another format
(`saveAs` false with another extension: PDF, plain text) goes to §6 or is refused.

### 3.3 «Tutti i comandi…» (G-794)

The engine runs in Focus (`view.focus`), which hides its ribbon. «Tutti i comandi…» in our bar runs
`wordcraft.execute("ui.focusRibbon", { value: true })`: WordCraft's whole ribbon drops over the page, as its own «⋯»
does, and goes away on a click on the page. The short bar's other verbs are WordCraft commands too (`window.wordcraft`,
`craft-web-api`). The spike checks the command names on the pinned release.

## 4. Which files the editor opens

| The current version is | The editor | Saves to |
| --- | --- | --- |
| A Word file (`.docx`; `.doc`, `.odt`, `.rtf` are converted by WordCraft and saved as `.docx`, the document then taking the new name) | WordCraft | the document's draft |
| A PDF (by its first bytes, as the preview) | PdfCraft, for annotations | the annotated copy's draft (§5) |
| A signed envelope (`.p7m`), a time-stamped file (`.tsd`, `.m7m`) | none: the verification and the content (§11) | — |
| Anything else | none: «Apri» downloads it, as today | — |

A draft on a document of the last two rows is refused (409 `document_not_editable`).

## 5. A PDF's annotated copy (G-796)

- **The original is never written by the editor.** A document whose current version is a PDF and that is not itself an
  annotated copy (`madeBy` other than `annotations`) never receives a version from the editor.
- **Opening a PDF opens its copy.** `GET /documents/:id/editing` on an original answers the annotated copy of its
  current version if there is one (`Editing.copy`), and the editor opens that copy, with «Apri l'originale» beside it
  (read-only). If there is none yet, it opens the original read-only for content; PdfCraft's first save then goes to
  `POST /documents/:id/annotated-copy`.
- **Making the copy.** `POST /documents/:id/annotated-copy` (`{ number }`, the original's version), in one transaction:
  a new document in the same practice, folder, proceeding and event, named «<name> (annotato).pdf», `madeBy =
  annotations`, `copyOfId` and `copyOfNumber` the original and its version; its **version 1 is the original version's
  exact bytes** (`source = copy`, `baseNumber` the original's number), sealed again under its own id. Unique by
  original, version and kind: a second request (two windows) answers the copy already made. The page then sends its
  bytes as the copy's draft, and from then on the copy is saved as §2. «Scarta le modifiche» leaves the copy at its
  version 1, a valid document.
- **A copy in the trash.** `annotated-copy` for a version whose copy is in the trash answers 409 `document_copy_trashed`
  naming it, and `Editing.copy` says `trashed: true`: the page offers «Ripristina la copia» (the documents spec's restore).
  A new copy is not made beside a trashed one. A re-export (§6) adds a version to the same PDF document and moves its
  `copyOfNumber` to the Word version it was exported from; the uniqueness of `madeBy = pdf` is per Word document, not per
  version.
- **A draft on the original itself** is refused with 409 `document_original`, whose body names the copy if one exists.
- **A newer original.** If the original got a new version after the copy was made, the page says «La copia annota la
  versione 2» and offers «Nuova copia dalla versione 3» (another copy, unique for that version).
- **The copy is a document.** It can be renamed, moved, exported, trashed; it is listed under the original
  («Copia annotata»). Trashing the original does not trash the copy; the copy then says «originale nel cestino», and
  once the original is deleted for good, «originale eliminato» (its `copyOfId` stays, naming nothing).
- Signing a copy is refused (409 `document_copy`): what is signed is an act, and an annotated copy is a working paper.

## 6. «Esporta in PDF» of a Word document

The filing act is a native PDF made from the text (§10.1). In the editor, «Esporta in PDF» first makes the draft a
version (`editor-manual`), then asks WordCraft for the PDF (its own export) and sends it with that version's number.
The server stores it as a document made by the app: name «<name>.pdf», `madeBy = pdf`, `copyOfId`/`copyOfNumber` the
Word document and that version. It refuses (409 `document_draft_newer`) when the Word document has a draft newer than
the version named, and (400 `document_not_pdf`) bytes that do not begin with `%PDF-`. Exporting again adds a version to
the same PDF document. The PDF is what is signed (§10).

## 7. The limit of D.M. 110/2023 (G-819)

The owner's answer of 14 December on G-819: «sì alle due»: the editor counts the characters against the limit, and the
kind of act is chosen on the document.

What the decree says, read on 14 December 2026 (D.M. 7 agosto 2023, n. 110, GU n. 187 of 11 August 2023, in force
26 August 2023; the text through the project's own reader of Normattiva):

| Rule | Source |
| --- | --- |
| The limits apply only to «cause di valore inferiore a euro 500.000» | art. 1 c. 1 |
| **80.000** characters: atto di citazione and ricorso, comparsa di risposta and memoria difensiva, atti di intervento and chiamata di terzi, comparse and note conclusionali, the first acts of an appeal | art. 3 c. 1 a |
| **50.000**: «le memorie, le repliche e in genere tutti gli altri atti del giudizio» | art. 3 c. 1 b |
| **10.000**: the written notes replacing the hearing (art. 127-ter c.p.c.), when no activity only possible at the hearing is needed | art. 3 c. 1 c |
| «Nel conteggio del numero massimo di caratteri non si computano gli spazi» | art. 3 c. 2 |
| Excluded from the count: the elements of art. 2 c. 2 a-d, h-n, the index and the summary, the indications required by law, date, place and signatures, the notification reports, case-law references in the notes | art. 4 |
| The limits may be exceeded for complex matters, saying why in the act, with an index and a summary after the heading; a counterclaim, a third-party call and the like justify a reasonable excess | art. 5 |

What the app does:

- **The kind of act** is a field of the document (`actType`, §1.2), chosen by the lawyer in the editor or in the
  document's row: «Atto introduttivo o conclusionale (80.000)», «Memoria o altro atto (50.000)», «Note scritte ex art.
  127-ter (10.000)», or none. The app never guesses it from the name.
- **The decree is for civil proceedings** (art. 1 c. 1: «gli atti del processo civile»), and a proceeding's type in Work
  is a free value of the firm's list, which cannot tell a civil case from an administrative, tax or criminal one. The
  kinds the lawyer chooses are civil acts by name, so choosing one is the lawyer's statement that the act is civil; the
  counter says «D.M. 110/2023, processo civile» beside the number. With no kind chosen nothing is shown.
- **Whether the limit applies** comes from the proceeding the document is linked to: `WorkProceeding.valueCents` below
  50,000,000 → applies; at or above → does not; `valueIndeterminable` or no value, or no proceeding → «Valore della
  causa non indicato»: the count is shown, the limit as a reference only. The app does not decide a legal question.
- **The count** is the page's: WordCraft's own count of the characters without spaces (`ui.statusCount`,
  `charactersNoSpaces`), read from the engine. It counts the whole text: the exclusions of art. 4 are the lawyer's to
  subtract, and the counter says «escluse le parti dell'art. 4, da sottrarre» once beside the number. Over the limit
  it says so and reminds art. 5; it never blocks saving, exporting or signing.
- The server gives the limit (`Editing.limit`, §9); the counter in the bar is drawn by the rifinitura work.

## 8. The routes

Under `/api/work`, local mode only, with the rules of the members spec §6 (zod, fixed Italian messages, uuids
guarded). On every route **`version` is the row's version** (optimistic concurrency, as everywhere in Work) and
**`number` is a version number** of the document.

| Route | What |
| --- | --- |
| `GET /documents/:id/editing?session=` | What the editor opens (§2.3, §5): `Editing`; `session` (optional) is the editor's own, so that a page reloaded is not locked out by its own hold; the bytes with `GET /documents/:id/editing/content` (a download, as every file) |
| `PUT /documents/:id/draft` | multipart: `file`, `session`, `seq`, `base` (the number it started from), `draft?` (§2.6). Creates or overwrites the document's draft. 200, `{ draft: { id, size, updatedAt }, document }` |
| `POST /documents/:id/draft/hold` | `{ session }`: renews the hold |
| `POST /documents/:id/draft/commit` | `{ session, seq, version, note?, source: 'editor-close' \| 'editor-manual' }`: the draft becomes a version; 201, `DocumentDetail` |
| `DELETE /documents/:id/draft?session=&seq=&draft=` | «Scarta le modifiche»: the draft and its file go; nothing else changes |
| `POST /documents/:id/annotated-copy` | `{ number }`: §5; 201 (or 200 when it exists), the copy's `DocumentDetail` |
| `POST /documents/:id/export-pdf` | multipart: `file` (WordCraft's PDF), `number` (the Word document's version): §6; 201, the PDF document |
| `PATCH /documents/:id` | as in the documents spec, plus `actType` (§7) |
| `GET /signing/devices` | §10.4: the certificates the shell sees on the tokens |
| `POST /documents/:id/sign` | `{ version, number, format: 'pades' \| 'cades', device: { kind: 'card', certificate } }`: §10; 201, `DocumentDetail` |
| Verification, integrity, the check before filing | §11.5 |

Errors, beside the documents spec's:

| Status, `error` | When |
| --- | --- |
| 409 `document_original` | a draft on an original PDF (the body names its copy, if any) |
| 409 `document_not_editable` | a draft on a document that is not Word nor PDF (§4) |
| 409 `document_copy` | signing an annotated copy |
| 409 `document_copy_trashed` | an annotated copy asked for a version whose copy is in the trash (§5) |
| 409 `document_held` | a draft held by another session, or a save from a session whose hold expired and was taken |
| 409 `document_draft_superseded` | a save, commit or discard not later than the session's last (§2.6) |
| 503 `document_file_missing` | the draft's or the version's file is not in the store, or does not open |
| 409 `document_draft_missing` | a commit with no draft |
| 409 `document_draft_newer` | an export naming a version older than the draft (§6) |
| 400 `document_not_pdf` | an export whose bytes are not a PDF |
| 413 `document_too_large` | a draft over 100 MB, as an import |
| 409 `signature_busy` | a signature while another is waiting for the PIN (one at a time) |
| 409 `signature_cancelled` | the lawyer closed the PIN window, or left it open past 120 s |
| 409 `signature_device_missing` | the token was removed, or the certificate is no longer on it |
| 422 `signature_failed` | the token refused, or the returned signature does not verify against the certificate (§10.2); the reason in fixed words, never the token's text |
| 503 `signature_unavailable` | no shell: the server started outside the app, or the shell did not answer within 130 s |

400 for a `number` the document does not have; 404 as in the documents spec.

## 9. The types

```ts
type VersionSource = 'editor-close' | 'editor-manual' | 'editor-recovered' | 'copy' | 'signature';
type ActType = 'atto-introduttivo' | 'memoria' | 'note-127-ter';
interface DocumentVersion { /* documents spec §9, plus: */ source: VersionSource | null; baseNumber: number | null; signature: 'pades' | 'cades' | 'xades' | null; /** §11.2: local display only. */ sha256: string }
interface Document { /* documents spec §9, plus: */ copyOf: { id: string; number: number; state: 'live' | 'trashed' | 'deleted' } | null; madeBy: 'annotations' | 'pdf' | null; actType: ActType | null }
/** Documents spec §9, plus the documents made from this one (§5, §6): live and trashed, never those deleted for good. */
interface DocumentDetail { copies: Array<{ id: string; number: number; madeBy: 'annotations' | 'pdf'; trashed: boolean }> }
interface Editing {
  document: DocumentDetail;
  from: 'draft' | 'version';
  draft: string | null;
  number: number;
  readOnly: boolean;
  heldBy: 'other-session' | null;
  editor: 'wordcraft' | 'pdfcraft' | null;
  /** For an original PDF: its annotated copy of the current version, if made (§5). */
  copy: { id: string; number: number; trashed: boolean } | null;
  /** §7: null when no kind of act is chosen. */
  limit: { actType: ActType; characters: 80000 | 50000 | 10000; applies: 'yes' | 'no' | 'unknown' } | null;
}
interface SigningDevice { kind: 'card'; certificate: string /* SHA-256 of the DER, hex */; subject: string; issuer: string; notAfter: string; qualified: boolean; token: string }
// Verification and SignatureCheck: §11.5.
```

## 10. The qualified signature (G-797)

### 10.1 What the PCT asks, and where each rule comes from

Read at the source on 14 December 2026: the «Specifiche tecniche previste dall'articolo 34, comma 1, del D.M. 21
febbraio 2011 n. 44», DGSIA provvedimento of 7 August 2024, prot. m_dg.DOG07.07/08/2024.0004292 (on the PST, page
«Specifiche Tecniche ex art. 34 DM 44/2011 - Provvedimento 7 agosto 2024», contentId ACC3429; in force 30 September
2024), with its two corrections of 16 September 2024 (prot. 0004740: art. 27 c. 1 and art. 17 c. 4) and of 30 October
2024 (prot. 0005785: art. 19 c. 12 c), neither of which touches the articles below. They replace the 2014 text, where
the same rule was art. 12.

| Rule | Source |
| --- | --- |
| The act is a PDF or PDF/A, with no active elements, made from a text document with selection and copy allowed (no scan), with no password | art. 15 c. 1 a, b, c, e |
| Signed «con firma digitale o firma elettronica qualificata esterna» | art. 15 c. 1 d |
| Structure **PAdES-BES (or PAdES Part 3) or CAdES-BES**; the signer's certificate **inside** the envelope; revocation information about it **forbidden** inside | art. 15 c. 2 |
| Several signatures are «firme multiple indipendenti» or parallel; their order is irrelevant; CAdES gives a single `.p7m` extension | art. 15 c. 2 |
| The hash function is the one of art. 4 c. 2 DPCM 22 February 2013, which delegates to AgID and meanwhile keeps CNIPA delib. 45/2009 (SHA-256; the deliberation's article to be cited in PR 6) | art. 15 c. 3 |
| Attachments are signed only where the law requires it; a compressed file is signed after compression | art. 16 c. 2 |
| The procura alle liti, original signed or image copy of a paper one, is a PDF or PDF/A with no active elements, **signed digitally by the lawyer** | art. 16 c. 3 |
| The act in the envelope is the PDF signed «secondo la struttura dell'articolo 15 comma 2»; attachments «eventualmente» signed | art. 17 c. 2 c, d |

So the core builds: **PAdES baseline B** (CMS detached, SHA-256, `signing-certificate-v2`, certificate included, no
revocation data) and **CAdES-BES** enveloping (`.p7m`), and adds a second parallel `SignerInfo` to an existing `.p7m`
rather than nesting. EU Implementing Regulation 2026/248 (replacing Decision 2015/1506; baseline profiles EN 319 122-1
and EN 319 142-1, applicable from 23 February 2027) is compatible with these structures; whether DGSIA aligns its
wording is to be watched.

### 10.2 Who does what

- **Core (local server)**: builds the structure (placeholder and byte range for PAdES, the signed attributes, the CMS)
  with pkijs/asn1js, pinned; asks for one raw signature over the signed attributes; writes the result as a new version
  (`source = signature`; for CAdES the name gains `.p7m`). The unsigned version stays, byte for byte.
- **Shell (lexcraft-app)**: talks to the token through PKCS#11 (`cryptoki`, Apache-2.0, pinned), never the page.
- **Page**: only chooses the document, the format and the certificate.

### 10.3 Smart card and token: the module

The vendor's PKCS#11 module is found among known paths (Bit4id `libbit4xpki.dylib` in the PKIManager bundle on macOS;
others to be listed in PR 6) or chosen once by the lawyer in the shell's settings.

### 10.4 The shell protocol (as `LEXCRAFT_PICK`)

- `LEXCRAFT_SIGN_LIST id=<uuid>` → `sign-list id=<uuid> cert=<base64 DER>…` or `sign-list id=<uuid> none`.
- `LEXCRAFT_SIGN id=<uuid> cert=<sha256 hex> name=<base64 document name> number=<n> format=<pades|cades>
  data=<base64 DER of the signed attributes>` → `sign id=<uuid> sig=<base64>` | `sign id=<uuid> cancel` |
  `sign id=<uuid> error=<code>`.
- The shell opens its own window (its `ui/`, a capability with one command) that reads «Firmi «<name>», versione <n>,
  in formato <PAdES|CAdES>, come <signer>?»; the PIN goes only to `C_Login`, then `C_Logout`. One request at a time; a
  window left open 120 s is a cancel. Lines parsed strictly; a PIN never in a line or a log.
- **The server checks before it writes**: the returned signature must verify against the chosen certificate's public
  key over the signed attributes, and the result must verify as a whole (§11.1); otherwise 422 `signature_failed` and
  nothing is written.

### 10.5 Signature with no shell

The online server and a local server started outside the app answer 503 `signature_unavailable`.

### 10.6 Remote signature: an open standard, no provider chosen

The owner's answer of 14 December, verbatim: «possiamo predisporre e basta secondo gli standard aperti? Senza scegliere
nessun provider specifico?». So:

- **A generic client of the Cloud Signature Consortium API v2** (public: cloudsignatureconsortium.org, v2.2 of
  6 November 2025), in the shell. No provider is chosen, contacted or named: no provider's name in the code or in the
  interface.
- **The lawyer enters the service.** In the shell's own window: the CSC service's base address (https only), and the
  application credentials (client id and secret) that the lawyer's qualified provider gives. They are kept in the
  keychain (the database key's service, an account of their own), never in the database, a file or a log; the window
  shows that they are set, never their value. The lawyer's own username, password and OTP are typed at each use in
  the same window and kept nowhere.
- **The flow** (CSC v2), mirroring §10.4: the core sends the shell only the digest, the document's name, number and
  format; the shell calls `info` (the service's methods and its OAuth endpoint), obtains the service token,
  `credentials/list` and `credentials/info` (the certificate, which the core needs for the signed attributes, and
  whether the credential asks for an OTP), asks the OTP in its window, calls `credentials/authorize` (the SAD) and
  `signatures/signHash` (SHA-256, the signed attributes' digest), and answers the signature value. Neither the SAD, the
  tokens nor the OTP cross stdin. The core then builds PAdES or CAdES and checks the result as with the card (§10.4).
- **Only a digest leaves the computer**, to the service the lawyer chose and has a contract with; no LexCraft server is
  on the way. The digest is a fingerprint of the client's paper (B2 classes a file's `sha256` «personal; never»); it
  goes to the lawyer's own provider, acting for the lawyer.
- **Tests**: against a fake CSC service written from the standard (`info`, `oauth2/token`, `credentials/list`,
  `credentials/info`, `credentials/authorize`, `signatures/signHash`) with a software key and a test certificate,
  in the shell's and the core's suites; PAdES and CAdES made through it are verified on the result (§12).
- **The limit, said plainly**: until a qualified provider gives the lawyer application credentials, remote signing is
  not tried against a real service. The first real use is the first live test, and the page says so («Firma remota:
  configurata, mai provata con il tuo prestatore») until one signature has succeeded.
- No sign-up and no request to any provider, by the owner's choice.

For the record, what was found on 14 December before the choice (research only; nothing of it enters the product):

| Provider (qualified, Italian) | API for a desktop app | What the lawyer needs, and the price on the provider's page | What LexCraft needs |
| --- | --- | --- | --- |
| **InfoCert** | CSC API v1 and **v2.2**, documented in public (developers.infocert.digital, «e-Signature and e-Sealing») | A remote certificate, 3 years, **€49 + VAT**, plus €30 + VAT for the identification (SPID, video, CIE): €79 + VAT in all (infocert.it/firma-digitale/firma-remota); OTP from the MyInfoCert app, the InfoCert Sign app or SMS. Renewal «al prezzo non scontato», not stated | «application access credentials» from InfoCert (the docs say no more: contract and sandbox to be asked) |
| **Namirial** | SWS, SOAP and REST (docs.namirial.app/products/sws): an on-premise Docker image or SaaS that «must not be publicly exposed», i.e. a server between the app and Namirial; CSC declared, no public CSC endpoint found | Remote certificate, 3 years, **€59 + VAT** (namirial.it/firma-digitale/firma-remota); OTP by SMS, the Namirial OTP app or a device; identification included (SPID, CIE, CNS, video, an existing signature) | A commercial agreement and a server of its own (SaaS or ours): a LexCraft server would sit in the path, against G-621, unless Namirial gives a direct endpoint |
| **Aruba** | ARSS, proprietary, no public documentation (a tech brief on enterprise.aruba.it) | «OTP Mobile», 3 years, **€45.90 + VAT**, no shipping; «OTP Display» €48.90 + VAT + €10 shipping (pec.it/firma-digitale.aspx); OTP from the Aruba OTP app | A commercial agreement; documentation only under it |
| **Intesi Group** (Time4Mind) | Declares the CSC API, «only the hash» to its HSM (intesigroup.com/en/offer); no public developer documentation | No price found for a lawyer's remote certificate | A commercial agreement; documentation only under it |
| Poste Italiane (for comparison) | None published | Remote signature, 3 years, €45.75 VAT included, PIN + SMS OTP, through its own firmaOK! app (poste.it/prodotti/firma-digitale-remota.html) | — |


## 11. Integrity and verification tools

The owner, 14 December, verbatim: «sarebbe ottimo anche inserire delle utility per controllare l'integrità dei
documenti e della firma». Everything here runs on the computer, in the local server, and never sends a document
anywhere. Three tools: the verification of a signature (§11.1), the integrity of documents (§11.2), and the check
before filing (§11.3). None depends on a signing provider; they are built right after saving and versions (§13).

### 11.1 Verifying a signature

**What is recognised**, by the bytes, never by the name:

| Kind | Recognised by | Notes |
| --- | --- | --- |
| PAdES | a PDF with a signature dictionary (`/ByteRange`, `/Contents`, `/SubFilter` `ETSI.CAdES.detached` or `adbe.pkcs7.detached`) | every signature of the file, and document time stamps (`ETSI.RFC3161`) |
| CAdES | a CMS `SignedData` (`.p7m`, DER or base64) | envelopes inside envelopes (a `.p7m` of a `.p7m`, common in Italy) are opened up to five levels |
| Time-stamped files | `.tsd` (RFC 5544 `TimeStampedData`) and `.m7m` (MIME: a `.p7m` with its time-stamp response) | the inner file is verified as above |
| XAdES | an XML with a `ds:Signature` | **not required by the PCT**: the 2024 specifications name only PAdES and CAdES (art. 15 c. 2). A received XAdES file is verified when it arrives (an e-invoice, an act of a public body); none is ever made |

**What is checked, for each signature:**

1. **Integrity**: the digest of the signed content (for PAdES, of the byte range) equals the signed `messageDigest`,
   and the signature value verifies with the signer's public key. For PAdES, whether the byte range covers the whole
   file, and if not, what was added after the signature (an incremental update: annotations, another signature, or
   anything else, said by kind).
2. **Who signed**: name, fiscal code (`serialNumber` `TINIT-…`), the certificate's issuer, its validity dates, and
   whether it is qualified (QcStatements: `QcCompliance`, `QcSSCD`/QSCD) — read from the certificate.
3. **The chain**: built from the certificate up to a qualified service of a trusted list, with intermediates taken
   only from the file and from the lists (never fetched from the certificate's AIA `caIssuers`). The EU list of trusted
   lists (LOTL) is verified against the **LOTL signing certificates published in the Official Journal of the EU**,
   pinned in the app and updated with its releases; a LOTL that does not verify against them is refused. The LOTL then
   leads to the national lists (the Italian one is AgID's), each checked against the certificates the LOTL names for
   it. An XML signature counts only if its reference covers the whole document (`URI=""`, enveloped), against signature
   wrapping. The lists are cached and refreshed at most once a day. Only the LOTL and the Italian list are fetched
   ahead; another country's list is fetched when a signer of that country is first met.
4. **Revocation and expiry, and at what time.** A time counts only if it is proven: a valid time stamp (5) on the
   signature or the file. With one, revocation and expiry are judged at that time: a revocation after it does not
   invalidate the signature. **Without one, they are judged now**: a certificate revoked or expired today gives
   «Non verificabile», with the reason «manca una marca temporale che provi quando è stata apposta la firma». The time
   the signer declared (`signingTime`, the PDF's `/M`) is written by the signer and can be backdated: it is shown, as
   declared, and never used to decide (ETSI EN 319 102-1 gives the same answer, INDETERMINATE, when there is no proof
   of existence). The status comes from OCSP, or from the CRL when there is no responder (see «The network» below).
5. **The time stamp**: a CAdES `signature-time-stamp` attribute, a PDF document time stamp, or the `.tsd`/`.m7m`
   wrapper: its own signature, its time-stamping authority on a trusted list, and the imprint matching what it stamps.
6. **Several signatures**: parallel signatures (several `SignerInfo` of one envelope, the PCT's «firme multiple
   indipendenti», art. 15 c. 2) are each verified; a countersignature (the `countersignature` attribute, a signature of
   a signature) is verified and shown under the signature it signs.
7. **The algorithms**: SHA-256 or stronger is accepted; SHA-1 is reported as a problem.

**The answer in plain words**, one per signature and one for the file:

| Result | When | Example of the reason |
| --- | --- | --- |
| **Valida** | integrity holds, the chain reaches a qualified service on a trusted list, not revoked nor expired at the time proven by a time stamp, or now when there is none | «Firma qualificata di Mario Rossi, certificato di un prestatore qualificato italiano, non revocato alla data della marca temporale (14/12/2026 10:32)» |
| **Non valida** | the content changed, the signature value is wrong, or the certificate was revoked or expired before the time proven by a time stamp | «Il documento è stato modificato dopo la firma» |
| **Non verificabile** | something could not be checked: no network for the lists or the revocation, an issuer not on any list, an unknown format; or the certificate is revoked or expired now and no time stamp proves the signature came before | «Manca una marca temporale che provi quando è stata apposta la firma: il certificato oggi è revocato» · «Senza rete: non ho potuto controllare la revoca del certificato» |

The file is «Valida» only if every signature is. The words are fixed sentences of the server, never text from the
file or from a remote service. The result is never stored (it depends on the day and on the network); the page asks
again when the lawyer opens the panel.

**The network, declared.** Verification goes out only for public data, and the panel says so: the trusted lists (the
LOTL from the Commission, the national lists it names) and the revocation status (OCSP or CRL). Those services learn
which certificate is being checked, never the document. Because a certificate's addresses come from a file that may be
hostile:

- revocation is fetched only after the chain has reached a service on a trusted list, and only from the addresses of
  certificates that chain validated;
- AIA `caIssuers` is never fetched;
- only `http` and `https`, never a loopback, private, link-local or multicast address (checked after resolution, and
  the connection made to the very address checked, against DNS rebinding), no redirects, 5 s and 1 MB at most per request;
- so a received file cannot make the app call the computer itself or the office network, nor tell its sender when it
  was opened beyond what the issuer's own responder learns.

With the network off, or with the lawyer's setting «Verifica senza rete», the checks that need it come back «Non
verificabile» with the reason.

**Hostile files.** Every parse of a received file (CMS, nested envelopes, PDF revisions, MIME of `.m7m`, ZIP for the
filing check) runs in a worker, as the text extraction does (`src/work/documents/textWorker.ts`), with bounds: the
file's 100 MB, five levels of nesting, 1,000 entries and 500 MB uncompressed for an archive, 20 s. Past a bound the
answer is «Non verificabile» or «non controllato», never a crash. RAR and ARJ archives are not opened: the filing check
says «contenuto non controllato».

**PDF signatures are read from the raw file.** pdf.js does not expose the byte ranges, the signature dictionaries, the
DSS or the incremental updates; the server reads the trailer chain and each signature's dictionary itself (bounded,
in the worker), checks `/ByteRange` against the file's length, and loads each revision with pdf.js to say what an
update after a signature added (`addedAfter`).

**PdfCraft already shows signatures** (its own validation, with no EU trusted lists, no online revocation and no
PKCS#11 yet: `docs/gaps.md` §10 of its repository, read on 14 December). In the editor it stays the viewer; the
result the app gives is the local server's, the same for a PDF and for a `.p7m`, and the panel beside the sheet shows
that one. So that the screen never shows two verdicts, PdfCraft's own signature panel is hidden in host mode, or if
the spike finds it cannot be, it is labelled «verifica di PdfCraft, non definitiva». Nothing of the verification is
rewritten in PdfCraft.

### 11.2 Integrity of documents

- **The fingerprint of every version.** B2 computes a SHA-256 of every version (`sha256`, «personal; never»: never
  answered). The owner's wish changes the «never answered» for the computer only: the version list and the practice's
  register show each version's SHA-256 in the app (`DocumentVersion.sha256`, §9); it is still never mirrored, never in
  a log, never sent, and never returned by the local MCP server's tools (`2026-12-08-desktop-local-mcp-design.md`).
  Versions imported before have it already.
- **«È lo stesso file?»** The lawyer drops a file (the one filed, the one received by PEC, a copy from the court's
  portal) on a document: `POST /documents/:id/compare`, multipart `file`. The server computes its SHA-256 and answers
  which version is byte for byte identical, or none; the dropped file is read in memory and kept nowhere. For a signed
  file it also compares the signed content: «stesso contenuto, firmato in più» when the dropped `.p7m` envelops a
  version's exact bytes.
- **The store's own check.** «Verifica l'integrità» on a document, or on a whole practice (one version at a time,
  streamed, with progress), decrypts each version and compares it with its stored SHA-256 (the encryption already refuses a changed file; this also finds a file missing
  from the store). Answer: each version «integra», «alterata» or «mancante».
- **The annotated copy and its original** (G-796): the original's version is shown «integra» against its fingerprint
  at import, and the copy's version 1 is shown identical to it (same SHA-256); what the copy adds after it is listed
  by kind and page (highlights, notes, ink), read from the PDF's annotations with pdf.js. The original is never opened
  for writing.

### 11.3 The check before filing

`GET /documents/:id/filing-check?number=` for the act, and `POST /filing-check` with a list of documents (`{ act:
{ id, number }, attachments: [{ id, number }] }`) for a whole filing. A list of what is wrong, each item with its rule.
It never blocks anything: the lawyer files with the court's own tools.

| Check | Rule (specifications of 7 August 2024, DGSIA prot. 0004292, with the corrections of 16 September 2024) |
| --- | --- |
| The act is a PDF or PDF/A, by its bytes | art. 15 c. 1 a |
| No active elements: actions of type JavaScript, Launch, URI, SubmitForm, ImportData (wherever they sit: `/OpenAction`, `/AA`, annotations, form fields; a plain `GoTo` is not active), embedded files, `/RichMedia`, XFA forms | art. 15 c. 1 b |
| Made from a text, not a scan: every page has a text layer; pages that are only an image are listed («sembra una scansione») | art. 15 c. 1 c |
| Signed: PAdES-BES or CAdES-BES, the certificate inside, **no revocation information inside** (no DSS dictionary, no `adbe-revocationInfoArchival`, no `RevocationValues`), the signature verified as §11.1 | art. 15 c. 1 d, c. 2 |
| The hash is SHA-256 | art. 15 c. 3, DPCM 22 February 2013 art. 4 c. 2 |
| No password (no `/Encrypt`) | art. 15 c. 1 e |
| An attachment is in a format of the list, by its bytes and its extension. The text: «a) documenti impaginati - PDF o PDF/A (.pdf), Rich-Text Format (.rtf). b) Immagini raster - JPEG (.jpg, .jpeg), TIFF (.tif, .tiff), GIF (.gif), DICOM (.dcm). c) Video - formati video delle famiglie MPEG2 e MPEG4 (.mp4, .m4v, .mov, .mpg, .mpeg), AVI (.avi). d) Audio: MP3 (.mp3), FLAC (.flac), audio RAW (.raw), Waveform Audio File Format (.wav), AIFF (.aiff, .aif). e) Testo - TXT (.txt). f) Ipertesto – XML Extended markup language (.xml), HTML (.html,.htm). g) Posta elettronica - eml (.eml), purché contenenti file nei formati di cui alle lettere precedenti (a-f) h) Posta elettronica - .msg, anche se contenenti file nei formati di cui alle lettere da a) a g). i) Formato compresso: è consentito l'utilizzo dei seguenti formati compressi purché contenenti file nei formati previsti alle lettere precedenti: .zip, .rar, .arj» | art. 16 c. 1 |
| An attachment has no macros or variable fields (an Office file with macros is not in the list anyway; a PDF is checked as the act) | art. 16 c. 1 |
| A signed compressed file is signed after compression (the `.zip` is inside the `.p7m`, not the reverse) | art. 16 c. 2 |
| The procura is a PDF or PDF/A with no active elements, signed digitally (the lawyer marks which document is the procura) | art. 16 c. 3 |
| The size. The text: «La dimensione massima consentita per la busta telematica è pari a 60 Megabyte»; the correction of 16 September 2024 (prot. 0004740): «Al comma 4 dell'art. 17 dove è scritto "la busta telematica" leggasi "l'atto.enc"» | art. 17 c. 4 |
| The act's file name | art. 17 c. 2 c: «nome file (libero)»: no rule; the check only says if the extension does not match the content |

On the size: the app does not build the Atto.enc (filing is outside, §«Where it stops»). It adds up the files and
says the envelope adds its encoding, so a total above about 44 MB is likely over 60 MB once encoded (base64: four
bytes for every three); the number is an estimate, and the item says so.

PDF/A: the check says whether the file declares itself PDF/A (its XMP `pdfaid`) and that the declaration is not a
validation. A full PDF/A validation is not offered (PdfCraft's is partial, its `docs/gaps.md` §9); the rule asks «PDF
o PDF/A», so a plain PDF passes.

### 11.4 The libraries, and why

| Library | Licence | For | Why this one |
| --- | --- | --- | --- |
| `pkijs` 4.0.1 with `asn1js` 4.1.0 | BSD-3-Clause | CMS `SignedData` (CAdES, PAdES's CMS), time stamps (RFC 3161, RFC 5544), OCSP, CRL, chain building | The complete CMS/PKIX implementation in JavaScript, on WebCrypto; maintained (last releases October and November 2026); used for building the signatures too (§10.2) |
| `@peculiar/x509` 3.1.0 | MIT | reading certificates and their extensions (QcStatements, policies, AIA, CRL points) | Same authors as pkijs, same ASN.1 base; maintained (October 2026) |
| `xmldsigjs` 3.1.0, `xadesjs` 3.1.0 | MIT | the trusted lists' XML signatures; a received XAdES file | The XML signature libraries of the same family; maintained (November 2026) |
| `pdfjs-dist` (already in the server, 6.5.438) | Apache-2.0 | a PDF's objects: text layer per page, annotations, JavaScript actions, attachments, XMP | Already a dependency (`src/work/documents/textWorker.ts`), run in its worker with its scripts off |
| `@signpdf/placeholder-plain` 4.1.0 | MIT | the PAdES placeholder and byte range when signing (§10) | Maintained (November 2026); only the placeholder: the CMS is pkijs's |

Versions, licences and last-publication dates as `npm view` gave them on 14 December 2026. All are compatible with MPL-2.0 (permissive licences), pinned exactly, and a version younger than two weeks waits.
Rejected: `node-forge` (dual BSD/GPL, its own crypto instead of WebCrypto), `pdf-lib` (no release since May 2022), the
Commission's DSS (Java, LGPL-2.1: a Java runtime in the app for one feature; it is used in CI as the reference
verifier instead, §12).

### 11.5 Routes and types

| Route | What |
| --- | --- |
| `GET /documents/:id/verification?number=` | §11.1: `Verification` |
| `GET /documents/:id/envelope-content?number=` | a `.p7m`, `.tsd` or `.m7m`'s content, as a download (§11.1) |
| `POST /documents/:id/compare` | §11.2: multipart `file`; `{ match: { number } \| null, sameSignedContent: { number } \| null }` |
| `POST /documents/:id/integrity` and `POST /practices/:code/integrity` | §11.2: `{ versions: [{ document, number, state: 'intact' \| 'altered' \| 'missing' }] }` |
| `GET /documents/:id/filing-check?number=`, `POST /filing-check` | §11.3: `{ items: [{ document, number, rule, severity: 'error' \| 'warning', message }] }` |

```ts
interface Verification { result: 'valid' | 'invalid' | 'indeterminate'; reasons: string[]; signatures: SignatureCheck[]; checkedAt: string; network: 'used' | 'off' | 'unreachable' }
interface SignatureCheck {
  format: 'pades' | 'cades' | 'xades';
  result: 'valid' | 'invalid' | 'indeterminate';
  reasons: string[];                       // fixed Italian sentences
  signer: { name: string; fiscalCode: string | null; issuer: string; qualified: boolean | null };
  time: { value: string; source: 'timestamp' | 'declared' } | null;
  integrity: 'valid' | 'invalid';
  coversWholeFile: boolean | null;         // PAdES
  addedAfter: string[];                    // PAdES: what an incremental update added, by kind
  chain: 'trusted' | 'untrusted' | 'unknown';
  revocation: 'good' | 'revoked-before' | 'revoked-after' | 'unknown';
  timestamp: { time: string; authority: string; result: 'valid' | 'invalid' | 'indeterminate' } | null;
  countersignatures: SignatureCheck[];
  algorithm: string;
}
```

## 12. Tests

- **Drafts**: a draft read back is the bytes sent; on the disk it is not; at every save the old file goes; a draft
  never appears in a mirror, a log, a refusal; a draft of another register answers 404; the hold refuses a second
  session and frees after expiry; at launch every draft of a live document becomes a version with `editor-recovered`, before
  the sweep, and a draft older than a day survives the sweep; a draft of a trashed document stays a draft; deleting
  for good removes the draft's file; a save after the hold was taken answers `document_held`; commit re-seals the file
  under the version's id; a commit with the document moved makes a version on top with «Da v3».
- **Originals**: the copy's version 1 is the original version's bytes; a draft on the original is refused; two copy
  requests at once make one copy; a second open finds the copy; discarding the copy's draft leaves version 1; signing the copy is refused; the original's bytes after an editing session are identical, hash for hash.
- **Export**: the PDF names the Word document's version; exporting twice adds a version; a newer draft and non-PDF
  bytes are refused.
- **The limit** (§7): each kind gives its number; the value of the proceeding gives `applies`; no proceeding or an
  indeterminable value gives `unknown`; nothing is ever blocked.
- **The page** (lexcraft-web): the bridge with a fake engine (events in, events out); a `save` goes to the draft, an
  export to `export-pdf`; closing commits; a 503 keeps «Non salvato» and retries; no document byte in `localStorage`.
- **Signing** (core): PAdES and CAdES built around a signature from a software token (SoftHSM2 in CI) verify with an
  independent verifier (the EU DSS demo's library in CI, or OpenSSL `cms -verify` for CAdES and `pdfsig` for PAdES);
  the structure has what §10.1 requires; a refusal of the token leaves no version; a signature value
  that does not verify against the certificate leaves no version; a second signature while one waits is refused; the PIN appears in no line of stdout
  or stdin.
- **The shell** (lexcraft-app): the protocol lines parsed strictly (§10.4); the PIN window's capability allows one
  command; a PIN never in a log; SoftHSM2 in CI.
- **Verification** (§11.1): a valid PAdES, CAdES, nested `.p7m`, `.tsd` and `.m7m`; a file changed after signing; a
  PAdES with an incremental update after the signature (annotations; another signature; anything else); parallel
  signatures and a countersignature; an expired, a revoked-before, a revoked-after and a non-qualified certificate; a
  SHA-1 signature; without the network (`indeterminate`, with the reason); a trusted list whose signature does not
  verify; a received XAdES. Each result agrees with the Commission's DSS run in CI on the same files. No request
  carries a document byte (the network calls are recorded in the test and checked).
- **Integrity** (§11.2): `compare` finds the identical version, none for a changed byte, and the signed content of a
  `.p7m`; the dropped file is nowhere on the disk after; `integrity` finds an altered and a missing store file; the
  fingerprint is in no mirror and no log.
- **The check before filing** (§11.3): one fixture per rule, each failing exactly its rule: a scan, JavaScript, an
  embedded file, a password, revocation data inside, SHA-1, an attachment format outside the list, a `.p7m` of a
  `.zip` passing and a `.zip` of a `.p7m` failing, the 44 MB estimate.
- **Hostile verification input**: a certificate whose OCSP, CRL or AIA address is 127.0.0.1 or a private address is
  never called; a LOTL signed by another key is refused; a trusted list with a wrapped signature is refused; a
  revoked-now certificate with no time stamp gives `indeterminate` with the time-stamp reason; a nested envelope six
  levels deep and a ZIP bomb stop within the bounds.

## 13. Pull requests, in order

1. This design. Docs only.
2. **Spike** (no product code): WordCraft and PdfCraft web in the app's window (WKWebView on macOS, WebView2 on
   Windows): WebGPU or the WebGL2 fallback, the size and first load, typing with accents, Focus and `ui.focusRibbon`,
   `file.save` in host mode without a dialog, the export to PDF, the browser's storage after a session. Its result
   decides §3 before any product PR of the page.
3. core: `WorkDocumentDraft`, the new columns (one migration of the local fragment), drafts, hold, commit, the sweep,
   `editing`; the copy of §5, `actType` and the limit of §7; with the tests of §12.
4. core: integrity (§11.2): the fingerprints shown, `compare` (byte identity), `integrity`.
5. core: verification (§11.1), with the trusted lists and revocation; `envelope-content`; `compare`'s signed content.
6. core: the check before filing (§11.3).
7. web: the editor's page linked to WordCraft and PdfCraft (bridge, saving, «Tutti i comandi…», «Salva come
   versione», the count for §7), and the panels of §11; the sheet and the bar are rifinitura's (R11).
8. core: «Esporta in PDF» (§6).
9. core + shell: signing with the smart card (§10.4) — the shell's PKCS#11 and PIN window in lexcraft-app, PAdES and
   CAdES in the core.
10. shell + core: remote signing through a generic CSC v2 client, tested against a fake CSC service (§10.6).

4 to 6 depend on no provider and start right after 3. Each with its tests and a review; an attack review on 3 (it
stores client files), 5 (it parses untrusted signed files and goes to the network), 6 (it parses untrusted PDFs), 7
(it runs two engines in the app's page), 9 (it signs) and 10 (it talks to a signing service).
