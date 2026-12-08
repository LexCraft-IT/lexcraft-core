# Work: time, expenses and fee documents (B3). Plan

Spec: `docs/superpowers/specs/2026-12-07-work-time-fees-design.md`. Decisions G-687…G-690. Local mode only: every table
is in the local fragment, and the online server answers 404 on `/api/work`.

Two pull requests after the contract. Each with its tests, the classes, and a review; an attack review on the first,
which is the first to store amounts.

## PR A: the schema, entries, rates, hours

1. `prisma/local/work.prisma`: `WorkEntry`, `WorkFeeDocument`, `WorkCollection`, with their classes; the back
   relations; `WorkPractice.hourlyRateCents` and `WorkMember.hourlyRateCents`, each last in its model, so that a file
   that adds the column and a new file have the same columns in the same order.
   - `prisma/local/checks.sql`: the CHECKs of the three tables.
   - `npm run local:schema`, `npm run local:migration -- work_time_fees`: two columns added and three tables made, no
     table rebuilt.
   - Tests that hold exact lists grow on purpose: the models and the references to a member or a subject
     (`tests/local/workClasses.test.ts`, `tests/work/classes.test.ts`), the tables' count (`tests/local/migrate.test.ts`),
     the CHECKs with a valid row and a row that breaks each (`tests/local/checks.test.ts`).
2. `src/work/money.ts`, pure: `timeValue` (rounded half up, in whole numbers) and `appliedRate` (the entry's, else the
   practice's, else the member's).
3. `src/work/service/entries.ts`: list (100 a page, the newest day first, the cursor an id; filters `practice`,
   `member`, `kind`, `billing`, `from`, `to`, `scope`, `trashed`), create, change, trash, restore. An entry on an
   issued document is neither changed nor trashed (409 `entry_billed`); made not billable, it leaves its draft.
4. The rates: `hourlyRateCents` on a member (`service/members.ts`) and on a practice (`service/practices.ts`), in the
   bodies and in the answers.
5. `GET /views/hours`: the minutes of each day of an interval, at most 62 days, of the firm or of the session's member.
6. `src/work/contract.ts`: `Entry`, `EntryInput`, `EntriesPage`, `Hours`, `FeeDocumentRef`, and the rate on `Member`;
   the serializers held to them.
7. Measured, and written into the contract: what a money column takes through Prisma on the local file.
8. Tests: the value and its rounding; the precedence of the rates; every refusal, with no message repeating a
   description; the list's filters and pages; the trash, of an entry and of its practice; `billing` on rows of documents
   written as PR B will write them; the hours; two accounts; the online 404s.

## PR B: fee documents, collections, the totals

1. `src/work/service/feeDocuments.ts`: list, create (by itself, with `take`, with `entryIds`, or an invoice from a
   proforma), read with its entries and collections, change, `take`, issue (the amount and the applied rates written),
   reopen, trash, restore. The number: the practice's code and a counter read from the practice's documents, the trash
   included, never given twice.
2. A proforma and its invoice (spec §4.3): the copy at creation, no entries of its own, the state `invoiced`, the
   refusals `proforma_invoiced` and `fee_document_draft`.
3. `src/work/service/collections.ts`: list, create (on a document or as an advance), change, trash, restore.
4. The totals, each defined once (spec §6), a pair counted once: `GET /practices/:code/accounts`, `accounts` in
   `GET /views/practice/:code`, `GET /views/to-bill`, `GET /views/fees`.
5. `src/work/contract.ts`: the rest of the B3 types.
6. A recipient and the address book: a subject a live document names is in use; a merge moves the documents to the
   surviving subject; a practice back from the trash brings its documents' recipients back.
7. Tests: a document's life and each refusal; a proforma and its invoice in every total, before and after the invoice
   is issued; the totals on a fixture built by hand; scopes; a register past 999 values; the canary.

## Not in B3

The prefill of a draft from the forensic parameters (spec §12): a design. The owner decided (G-695): the tables of
`mcp-legal-it` become data files, which the app reads with a small engine of its own verified against `mcp-legal-it`'s
published cases; nothing is sent online for a fee. No field, route or table is added for it.
