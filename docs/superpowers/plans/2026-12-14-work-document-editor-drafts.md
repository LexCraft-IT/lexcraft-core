# Plan: the document editor's drafts, versions, annotated copies and kind of act (PR 3)

Spec: `docs/superpowers/specs/2026-12-14-work-document-editor-design.md` (the «editor spec»), §1, §2, §4, §5, §7, §8,
§9 and §12 for the parts below. Local mode only. Branch `feat/editor-drafts` from `develop`. The local migration is
reserved for T189 in the owners' register (14 December).

Not in this PR: «Esporta in PDF» (§6, PR 8), the integrity tools (§11, PR 4-6), signing (§10), the web page (PR 7).

## Tasks

1. **Schema.** In `prisma/local/work.prisma`: the model `WorkDocumentDraft` (§1.1: `@@unique([documentId])`,
   `memberId` required, relation to `WorkDocument` with `onDelete: Cascade`, to `WorkMember` and `WorkRegister`, an
   index on `registerId` and on `memberId`); on `WorkDocument` `copyOfId`, `copyOfNumber`, `madeBy`, `actType` (§1.2,
   with `@@unique([copyOfId, copyOfNumber, madeBy])`) and the back-relation `drafts`; on `WorkDocumentVersion`
   `source`, `baseNumber`, `signature` (§1.3). Every field with its `/// class: …; mirror: …`. CHECKs in `checks.sql`
   for `madeBy`, `actType`, `source`, `signature` values. `npm run local:schema`, then
   `npm run local:migration -- work_document_editor`. Tests: `tests/local/schema.test.ts`, `checks.test.ts`,
   `workMigration.test.ts`, the classes test.
2. **Drafts service** (`src/work/service/documentDrafts.ts`), with the store of `src/work/documents/store.ts`:
   - `editing(id)` (§2.3, §5: the draft or the current version; for an original PDF its live or trashed copy;
     `editor` from the current version's `preview`/type; `readOnly`/`heldBy` from the hold; `limit` from `actType` and
     the linked proceeding's `valueCents`/`valueIndeterminable`, §7);
   - `putDraft` (multipart; 413 over 100 MB; refuses `document_original`, `document_not_editable`, `document_held`;
     writes the new file under a new id first, then the row in a transaction, then removes the old file);
   - `hold`, `commit` (re-seal under the new version's id with `fileFacts`, `source`, `baseNumber`, note «Da vN» when the
     document moved; rows and draft removal in one transaction; the draft file after), `discard`;
   - `annotatedCopy(id, number)` (§5: one transaction, version 1 = the original version's bytes re-sealed, `source =
     copy`; unique; 409 `document_copy_trashed`).
3. **Routes** in `src/work/router.ts` for §8's editing, draft, hold, commit, discard, annotated-copy; `PATCH
   /documents/:id` takes `actType`. zod schemas beside the others in `service/documents.ts`. `DocumentDetail` gains
   `copyOf`, `madeBy`, `actType`, `copies`; `DocumentVersion` gains `source`, `baseNumber`, `signature` (null for now:
   the reader comes in PR 5). `sha256` is not answered yet (PR 4).
4. **Launch.** In `src/local/main.ts`, behind the one-time steps' gate and **before** `sweepOrphanDocuments`: every
   draft of a live document becomes a version (`editor-recovered`, note «Salvata alla riapertura dell'app»). The sweep
   counts draft ids as named.
5. **Trash and deletion** (§2.5): a trashed document keeps its draft; `editing` refuses it; deleting for good removes
   the draft's file with the versions' files.
6. **Change log and events**: a commit is logged as a new version is (`logDocument`); a draft save is not logged (it is
   not a change of the document). No file name, folder name or note in any log line or event key (the canary test).
7. **Tests** (`tests/work/documentDrafts.test.ts`, a disposable database as every server test): every item of the
   spec's §12 «Drafts», «Originals» and «The limit», plus the routes' refusals of §8 that this PR introduces.

## Review

An independent review after the PR, and an attack review (it stores client files): the store, the hold, the
recovery, the sweep, the copy's transaction.
