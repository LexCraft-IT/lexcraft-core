# Work: a practice's documents (B2), in the desktop app only

Status: contract in draft, 7 December 2026. Tables, routes and response shapes come first, so that the web can build
its screens on fake data with the same shapes (`fakeWorkApi`) while the core builds them. Local mode only. It extends
`2026-11-28-work-three-levels-design.md` (the «Work spec» below) and `2026-12-03-work-soggetti-members-design.md` (the
«members spec»), and changes nothing online. **Four questions are the owner's** (the next section): the contract is
written on the answer recommended for each, and changes where he answers otherwise.

The decisions it rests on:

- **G-663**: the order of the gestionale's backend blocks is B1 + B5, then B3 time and fees, then B2 documents, then B4
  templates. This design covers B2.
- **G-665**: a practice's files live in a local table, never in the dossier's `PraticaFile`. Client documents never
  leave the computer.
- **G-621, G-644**: client data never reach LexCraft's servers. A client's documents are client data before anything
  else.
- **G-629**: practices live as folders the lawyer can edit outside the app; the folder holds «links to the client's
  documents where they are, never copies» (Work spec §8.1). §7 says how that folder and these documents meet.
- **G-613**: the app's database is encrypted. So is every file this design stores.
- **G-664**: dossiers stay as the research tool, linkable to a practice.
- **G-638, G-639, G-641**: every field carries a data class and a mirror rule.
- The v4.1 prototype is the screens' reference: a practice's «Documenti» tab, with its strip («Documenti», «Spazio
  usato», «Spazio per tipo»), «Importa», the folders, the chips by type, the filter by proceeding and the table (name,
  folder, type, size, version, date, linked to); and an event's page, which links its documents. «Nuovo da modello»
  is B4.

## Where B2 stops: four questions for the owner

B2 could grow into a document management system. It is written to stop at **what the practice holds, where it is
filed, what it is linked to, and its versions**. Each question has the answer the contract assumes.

1. **Where B2 stops.**
   - Assumed inside: importing a file of any kind; a folder per document; a link to a proceeding or to an event;
     versions; getting the file back; the trash; the count and the space used, by type.
   - Assumed outside: templates and documents generated from the practice's data (B4); anything that reads inside a
     file (extracted text, search in the content, OCR, a preview drawn by the app); signatures, PEC and court filing;
     e-mail brought in as messages; sharing a document with a client; pseudonymised copies; the access of a connected
     AI application; whether a document came in or went out, and a protocol date.
2. **Where the file lives.**
   - (a) **Only in the app's encrypted archive.** The lawyer opens it from the app, which writes a working copy for
     the program that edits it, and takes it back as a new version when he says so. Nothing readable stays in the
     practice folder.
   - (b) **As a real file in the practice folder**, in clear, which a word processor edits in place and an agent
     reads. The app keeps the history.
   - Assumed: (a). It is what G-665 and G-629's «never copies» say together, the folder is plain text that any agent
     with access reads whole (Work spec §8.6), and the folder is not merged yet. (b) can be added later, document by
     document, without changing these tables (§7).
3. **How large a file, and of which kinds.** Assumed: any kind, since the server never opens one; at most 100 MB
   each; no ceiling per practice, and the page shows the space used. (The dossier's act files take a closed list of
   formats, 25 MB each: they are read, these are not.)
4. **Deleting for good.** A document in the trash keeps its files on the disk. Assumed: the lawyer can delete one for
   good from the trash; the files are removed from the disk and the rows go; the change log keeps that a document of
   that practice was deleted, and nothing of its name.

## Risks first

- **These are the client's own papers.** Of everything Work holds they are the most sensitive, and the largest.
  - The two tables are in the local fragment (`prisma/local/work.prisma`); the online schema names neither.
  - `/api/work` is mounted only under `LOCAL_MODE`. Online it answers 404. Tests prove both (§10).
  - A file's content is never mirrored, never extracted, never sent anywhere. Its name is free text and may name
    anybody: `pseudonymisable; pseudonymise`, as a diary entry's text.
- **Encrypted at rest, like the database.** Each file is stored under a random id, encrypted with a key of its own
  (AES-256-GCM), and that key is kept wrapped with a key derived from the database's. It is the store the dossier's
  act files already use in the app (`src/pratica/fileStore.ts`), in a folder of its own. A file's name never reaches
  the disk.
- **A file is never run, and never shown, by the app's own origin.** The app's pages and the local server share an
  origin: an HTML or SVG file answered as a page would run as the app, with the lawyer's session. A document is
  always answered as a download (`Content-Disposition: attachment`, `application/octet-stream`, `nosniff`), whatever
  it is.
- **A name is a label, never a path.** A file's name and a folder's name are cleaned of separators and control
  characters and are stored as text. Nothing on the disk is named after them, so no name can point outside the
  store.
- **The database and the files are two things.** A row may be written and its file not, or the reverse, if the app
  stops in between.
  - The file is written first, the rows after, in one transaction. A file with no row is harmless and is removed at
    a later launch.
  - A deletion for good removes the rows first, the files after.
  - **A backup of the database alone is not a backup of the documents.** The app's backups (local-mode spec §7, M4)
    must take the files' folder with the database, or a restore brings back rows whose files are gone. This design
    names the folder; M4 owns the backup.
- **Size.** A file is read whole into memory once, to encrypt it. 100 MB is the bound that keeps that harmless on the
  computers the app runs on; a download is streamed back decrypted in one piece as well.
- **Space on the disk.** A full disk refuses an import cleanly (503, nothing written). The app never deletes a file
  to make room.
- **No connected application reaches them.** The dossier's act files have three routes an MCP client may call
  (testing only). A practice's documents have none in B2: they come with the local MCP server's Work tools, behind
  its own switches, in their own design.
- **A large register.** A practice has tens of documents, a register thousands. The lists are paged, the summary is
  read in groups by the database, and no query takes a list of ids that grows with the register (`src/work/chunks.ts`).

## 1. What is added, in one table

| Table | What a row is |
| --- | --- |
| `WorkDocument` | A document of a practice: its name, its folder, its date, what it is linked to |
| `WorkDocumentVersion` | One file of a document: the first, then each version put over it |

Nothing is added to an existing table. The files themselves are outside the database, in the store (§4).

## 2. Documents

### 2.1 `WorkDocument`

| Field | Type | Class; mirror | Notes |
| --- | --- | --- | --- |
| `id` | uuid | non-personal; yes | |
| `registerId`, `practiceId` | uuid | non-personal; yes | Always of one practice; it never moves to another |
| `proceedingId` | uuid? | non-personal; yes | Of the same practice |
| `eventId` | uuid? | non-personal; yes | The event it belongs to (a hearing's minutes); its proceeding is then the event's |
| `name` | text, 1 to 255 | pseudonymisable; pseudonymise | The name shown and given back on download, with its extension |
| `folder` | text, ≤ 200 | pseudonymisable; pseudonymise | A path of names, `Atti di causa/Memorie`; empty: «Da smistare» |
| `date` | day | personal; confirm | The document's own date; the day of the import until the lawyer writes it |
| `version`, `createdAt`, `updatedAt`, `deletedAt` | | as every Work row | |

- A document has no code. It is addressed by its id, in a path; its name never travels in a URL.
- **A folder is a label on the document**, not a thing of its own: the tree a page shows is the folders the practice's
  live documents have. A folder with no document does not exist, and nothing has to be made before a document is put
  in one.
  - At most four names, each of 1 to 60 characters, separated by `/`; no control characters; spaces trimmed.
  - The empty folder is the inbox, «Da smistare»: where an import lands when it names none.
  - The page proposes the names a firm starts with («Atti di causa», «Prove», «Corrispondenza»). They are the page's,
    not the server's.
- **The links.** A proceeding and an event are of the document's practice, as an entry's are (the time-and-fees spec,
  §2.1): an event brings its proceeding, and a proceeding named beside an event is the event's, or the request is
  refused.

### 2.2 `WorkDocumentVersion`

| Field | Type | Class; mirror | Notes |
| --- | --- | --- | --- |
| `id` | uuid | non-personal; yes | Also the name of the file in the store |
| `registerId`, `documentId` | uuid | non-personal; yes | |
| `number` | int | non-personal; yes | 1 for the first file, then 2, 3… Never given twice |
| `fileName` | text, 1 to 255 | pseudonymisable; pseudonymise | The name the file came with |
| `size` | int | non-personal; yes | Bytes of the file as it was imported |
| `sha256` | text | personal; never | Of the file as it was imported. A fingerprint of a client's paper: never answered, never mirrored |
| `wrappedKey` | bytes | personal; never | The file's own key, wrapped (§4) |
| `memberId` | uuid? | personal; never | Who imported it |
| `note` | text?, ≤ 300 | pseudonymisable; pseudonymise | What changed in this version |
| `createdAt` | | as every Work row | A version is never changed, so it has no `version` of its own |

- A version is written once and never edited. The document is what changes: a new version is a write on the
  document, which gets a new `version`.
- A new version keeps the document's `name`, unless the request asks to take the new file's.

### 2.3 What kind of file it is

`type`, computed from the extension of the current version's `fileName`, never stored and never read from the
content:

| `type` | Extensions | On the screens |
| --- | --- | --- |
| `pdf` | `pdf` | «PDF» |
| `word` | `doc`, `docx`, `odt`, `rtf`, `txt` | «Word» |
| `sheet` | `xls`, `xlsx`, `ods`, `csv` | «Excel» |
| `image` | `jpg`, `jpeg`, `png`, `tif`, `tiff`, `heic`, `gif`, `bmp` | «Immagini» |
| `email` | `eml`, `msg` | «Posta» |
| `archive` | `zip`, `7z`, `rar` | «Archivi» |
| `other` | anything else, or none | «Altro» |

A signed envelope (`.p7m`) is read by the extension before it: `atto.pdf.p7m` is `pdf`. It is a label for a filter,
not a check: the server trusts no extension for anything else.

## 3. The summary

`DocumentsSummary`, for one practice. Every document counted is live, of a live practice.

| Field | What it says |
| --- | --- |
| `count` | the practice's documents |
| `bytes` | the space they use: every version of each |
| `byType` | for each `type` that has a document, its documents and the space they use |
| `folders` | each folder that has a document, with how many it holds itself (a page adds a folder's subfolders) |

## 4. The store

- **Where.** A folder of the app's data folder, `work-files/`, beside the database and beside the dossier's
  `pratica-files/`. Inside it one folder per register, and in it one file per version, named by the version's id.
- **How.** As the act files (`src/pratica/fileStore.ts`): a random 256-bit key per file, AES-256-GCM with a random
  IV, the version's id as additional authenticated data, so a file moved under another id does not open. The file's
  key is wrapped with a key derived from the database's (HKDF, a label of its own), and kept in `wrappedKey`.
- **Without the database the files are noise**, and without its file a row answers 503 on a download and says so:
  the document is listed, marked as missing its file, and the app never invents one.
- **Orphans.** At launch, behind the one-time steps' gate, a file of the store that no version names, older than a
  day, is removed. Counted on stderr, never named.

## 5. The scopes

As in the members spec, `scope=firm|mine` is a way of looking, never a permission. On documents `mine` is the
practices the session's member is responsible or collaborator of, as in the practices' list. The server refuses
nobody (G-667).

## 6. The routes

The routes follow the rules of the members spec, §6: under `/api/work`, local mode only, zod on bodies and queries,
fixed Italian messages, a `version` on every write, uuids checked by a `router.param` guard.

| Area | Routes |
| --- | --- |
| Documents | `GET /documents`: filters `practice` (a code), `proceeding`, `event`, `folder` (with `practice`: the folder and its subfolders), `type`, `scope`, `trashed`; the newest `date` first; paged by `cursor`, 100 a page.<br>`POST /documents` (multipart: the part `file`, and the fields `practice`, `folder`, `proceeding`, `event`, `name`, `date`): 201, the document.<br>`GET /documents/:id`: the document with its versions.<br>`PATCH /documents/:id`: `name`, `folder`, `proceeding`, `event`, `date`.<br>`DELETE /documents/:id?version=`: to the trash, with its versions. `POST /documents/:id/restore` |
| Versions | `POST /documents/:id/versions` (multipart: `file`, and the fields `version`, `note`, `rename`): 201, the document with its versions |
| The file | `GET /documents/:id/content`: the current version's file. `?number=n`: that version's. Always a download |
| For good | `DELETE /documents/:id/permanent?version=`: only from the trash. 204 |
| A practice | `GET /practices/:code/documents/summary`: `DocumentsSummary`, for the tab's strip, its folders and its chips |

Which screen calls what:

| Screen | Calls |
| --- | --- |
| Practice, «Documenti» | `GET /practices/:code/documents/summary`, `GET /documents?practice=` with the folder, the type and the proceeding chosen |
| «Importa» | `POST /documents` for each file, with the folder that is open (none: «Da smistare») |
| A document's row: rename, move to a folder, link | `PATCH /documents/:id` |
| «Carica una nuova versione» | `POST /documents/:id/versions` |
| Opening a document | `GET /documents/:id/content`; what the app's window does with the bytes is §8 |
| An event's page, its documents | `GET /documents?event=` |
| The trash | `GET /documents?trashed=true`, `POST /documents/:id/restore`, `DELETE /documents/:id/permanent` |

## 7. The practice folder and these documents: one truth about files

The practice folder (G-629, Work spec §8) is built in two pull requests that are open and paused (#795 writes the
folder, #796 reads it back). They were written before G-665. This is how the two meet; nothing here changes those
branches.

- **What documents a practice has is said by `WorkDocument`, and only there.** The files are in the store, and only
  there. The folder never holds a document's file: G-629's «never copies» stands, and the folder is plain text that
  any agent with access reads whole.
- **What the folder work does today, and what changes when it resumes:**

  | In the folder | Today (#795, #796) | With B2 |
  | --- | --- | --- |
  | The practice's file, block «File della pratica nell'app» | lists the dossier's `PraticaFile` rows (name, version, day), read-only | lists the practice's `WorkDocument` rows: name, folder, version, date and what it is linked to, as a wikilink to the proceeding's or the event's file. Read-only, written by the app |
  | `Documenti.md` | written once, never changed by the app: the lawyer's own links to documents «where they are» | unchanged. It is for what the lawyer does not import: a path on a shared disk, an address. The app does not read it |
  | `WorkFolderFile` | the last text the app wrote of each file of the folder, the base of a merge | unchanged. A document's file is never in it |

  So one line of the folder's loader changes its source (`load.ts`, from `praticaFile` to `workDocument`), and no
  table of the folder work changes.
- **The dossier's act files are not the practice's documents.** `PraticaFile` stays what it is: the files of a
  dossier, in testing, with its own routes. In the app the practice's screens show the practice's documents; nothing
  is moved from one to the other, and no row of one names the other.
- **If the owner chooses a real file in the folder** (question 2, (b)): a document gains a mark «also in the folder»;
  the app writes its current version under `Pratiche/<practice>/Documenti/<folder>/<name>`, and reads a change back
  as a new version, by the file's fingerprint, never by its text. `WorkFolderFile` would hold that fingerprint, not
  the content. The two tables of B2 stay as they are: that design is the folder work's, after its two pull requests.
- **The migrations.** #795 adds `work_folder_files` in a migration of its own; B2 adds two tables in another. Neither
  touches the other's table. Whichever is merged second merges develop, deletes its migration folder and generates it
  again (the rule of the local schema).

## 8. What is not the server's: opening a document

A program that edits a document needs a file it can open. That file is a working copy in clear, outside the store,
and where it lives and when it is removed is the app's window's to decide (the shell, in its own repository), not
this contract's.

What the server gives for it: the bytes (`GET /documents/:id/content`), the document's `version`, and
`POST /documents/:id/versions` to take the edited file back. What the shell's design must say: the folder of the
working copies (private to the user, never a synced folder), that a copy is removed when the document is closed or
at the next launch, and that an edited copy is offered as a new version, never taken silently.

## 9. The types (TypeScript), as the routes answer them

`MemberRef` is the members spec's; `CodeRef` and `Day` are the time-and-fees spec's. A size is whole bytes.

```ts
type DocumentType = 'pdf' | 'word' | 'sheet' | 'image' | 'email' | 'archive' | 'other';

interface DocumentVersion {
  number: number;
  /** The name the file came with. */
  fileName: string;
  size: number;
  addedBy: MemberRef | null;
  note: string | null;
  createdAt: string;
}

interface Document {
  id: string;
  version: number;
  practice: CodeRef;
  proceeding: CodeRef | null;
  event: CodeRef | null;
  name: string;
  /** A path of names separated by `/`; empty: «Da smistare». */
  folder: string;
  /** From the current version's extension (§2.3). */
  type: DocumentType;
  date: Day;
  /** The current version: its number and its size. */
  currentVersion: number;
  size: number;
  /** False when the current version's file is not in the store: listed, and not downloadable. */
  hasFile: boolean;
  createdAt: string;
  updatedAt: string;
}
/** `GET /documents/:id`, and the answer of every write on a document. The newest version first. */
interface DocumentDetail extends Document { versions: DocumentVersion[] }

/** The fields of `POST /documents`, beside the part `file`. */
interface DocumentInput {
  /** On creation only: a practice's code. */
  practice: string;
  folder?: string;
  proceeding?: string | null;
  event?: string | null;
  /** Omitted on creation: the file's own name. */
  name?: string;
  /** Omitted on creation: today, in Rome. */
  date?: Day;
}
type DocumentPatch = Partial<Omit<DocumentInput, 'practice'>> & { version: number };
/** The fields of `POST /documents/:id/versions`, beside the part `file`. */
interface DocumentVersionInput {
  version: number;
  note?: string | null;
  /** True: the document takes the new file's name. */
  rename?: boolean;
}

interface DocumentsPage { documents: Document[]; nextCursor: string | null }

/** `GET /practices/:code/documents/summary`. */
interface DocumentsSummary {
  practice: CodeRef;
  count: number;
  bytes: number;
  byType: Array<{ type: DocumentType; count: number; bytes: number }>;
  /** Each folder that holds a document itself, by path; the empty path is «Da smistare». */
  folders: Array<{ folder: string; count: number }>;
}
```

A multipart field is text: `version` is sent as digits, `rename` as `true` or `false`, an empty `proceeding` or
`event` means none. A practice's name is not in these answers: a row names its practice by code.

## 10. Errors

Bodies are `{ detail, error? }`, and a validation refusal `{ detail, errors: [{ field, message }] }`, as everywhere in
Work. New `error` values:

| Status, `error` | When |
| --- | --- |
| 413 `document_too_large` | a file over the bound (100 MB: question 3) |
| 400 `document_empty` | a request with no file, or a file of no bytes |
| 409 `document_live` | deleting for good a document that is not in the trash |
| 503 `document_store_unavailable` | the store cannot be written (a full disk) or a file cannot be read back; nothing was written |

400 for what cannot be: a name that is empty once cleaned, or longer than 255; a folder of more than four names, or
with a name longer than 60; a proceeding or an event of another practice, or a proceeding that is not the event's;
`folder` asked without `practice`; a version's `number` that the document does not have.

404 for an id or a code that is not there, in the trash (but for restore and for the deletion for good), or of
another register.

## 11. Tests

- **Online**: every route of §6 answers 404 on the online server; the online schema names neither table; the online
  type check includes none of the new files.
- **Classes**: every field of the two tables has its class, and the ones of §2.1 and §2.2 are what the fragment says.
- **The store**: a file read back is the file imported, byte for byte; on the disk it is not; it does not open under
  another id, nor with another database's key; nothing on the disk is named after a document; an orphan is removed at
  the next launch, and a file a version names is not.
- **A name is a label**: names with separators, with `..`, with control characters, with a NUL, of 300 characters, in
  another alphabet; a folder with five names. None reaches a path.
- **Always a download**: an HTML file, an SVG, a file named `.html` come back with `attachment`,
  `application/octet-stream` and `nosniff`.
- **A document's life**: import, rename, move, link and unlink, a new version, its number never given twice, the
  trash and back, for good only from the trash, with the files gone from the disk.
- **A practice in the trash**: its documents are neither listed, nor counted, nor downloaded.
- **The summary** on a fixture built by hand: the count, the bytes of every version, each type, each folder.
- **Another account**: a document, a version and a cursor of another register answer as an id that does not exist.
- **A large register**: more documents than one statement takes values; the lists and the summary still answer.
- **The canary**: a file's name, a folder's name and a note are in no refusal, in no line on stderr and in no key of
  the change log.

## 12. Pull requests

1. This contract, with the owner's answers. Docs only.
2. The plan; the two tables and their migration; the store; import, the list, the document, its file, its changes,
   the trash.
3. Versions; the summary; the deletion for good; the orphans' sweep.

Each with its tests, the classes, and a review; an attack review on the second, which is the first to store a
client's file.
