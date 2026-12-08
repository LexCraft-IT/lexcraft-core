# Plan: a practice's documents (B2)

Spec: `docs/superpowers/specs/2026-12-07-work-documents-design.md`, with the owner's answers of 8 December
(G-696…G-699, G-709). Local mode only. Four pull requests after the contract, each with its tests, the classes and a
review; an attack review on the first that stores a client's file and on the one that parses a file for the preview.

## PR 2: the tables, the store, import, the list, the card, changes, the trash

1. `prisma/local/work.prisma`: `WorkDocument`, `WorkDocumentVersion`, with their classes; `checks.sql`; one migration
   (two tables made, nothing rebuilt).
2. `src/work/documents/store.ts`: the encrypted store (one file per version, a key per file wrapped with the store's,
   the version's id as AAD, written to a temporary name and renamed). `src/local/main.ts`: `work-files/` and its key.
3. `src/work/documents/files.ts`, pure: the type from the extension; the preview kind and an image's size from the
   first bytes; a name and a folder cleaned.
4. `src/work/service/documents.ts` and the routes: `GET/POST /documents`, `GET/PATCH/DELETE /documents/:id`,
   `POST /documents/:id/restore`, `GET /documents/:id/content` (always a download).
5. `src/work/contract.ts`: `Document`, `DocumentDetail`, `DocumentVersion`, `DocumentInput`, `DocumentsPage`.
6. Tests: what a file is; the store (byte for byte, nothing in clear, nothing named, another id or key does not open);
   import and its refusals with no file left behind; always a download; changes and the log; the trash, of a document
   and of its practice; the list's filters and pages; a missing file; another account; the online 404.

## PR 3: versions, the summary, the deletion for good, the orphans

1. `POST /documents/:id/versions`: a new file over the document, its number never given twice.
2. `GET /practices/:code/documents/summary`: count, bytes of every version, by type, by folder.
3. `DELETE /documents/:id/permanent`: from the trash only; rows first, files after.
4. The orphans' sweep at launch, behind the one-time steps' gate: a file of the store that no version names, older
   than a day.
5. An account deleted takes its documents' rows with it (a cascade); their files are the sweep's at the next launch
   a day later. Work deletes no practice for good.

## PR 4: the preview's server half

1. A Word file recognised at import (a ZIP whose `[Content_Types].xml` declares a Word document).
2. `GET /documents/:id/preview`: the Word file as HTML from an allowlist, bounded in size, in uncompressed size and in
   time. The drawing of PDF and images is the web's, on the shapes of PR 2.
