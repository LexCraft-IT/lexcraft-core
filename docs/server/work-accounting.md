# Work: time, fees, quotes, documents' lines, collections, totals

## Time and expenses: entries, rates, hours

Time and expenses (`docs/superpowers/specs/2026-12-07-work-time-fees-design.md`, G-687…G-690; plan
`docs/superpowers/plans/2026-12-07-work-time-fees.md`). The schema of the whole block (`WorkEntry`,
`WorkFeeDocument`, `WorkCollection`, `hourlyRateCents` on a member and on a practice: two columns added, three
tables made, no table rebuilt), the entries, the rates and the hours; then the fee documents, the collections and
the totals. `service/entries.ts`: `/entries` (100 a page, the newest day first, the cursor
an id), `/views/hours`. Records only (G-687): no tax, no page, no fiscal number, no payment deadline. What a time
entry is worth is `src/work/money.ts`, pure: `timeValue` rounds half up to the cent, once, on the entry, in whole
numbers, so a total is a sum of entries already rounded; `appliedRate` is the entry's own rate, else the
practice's, else the member's (G-690), and a rate of zero is a rate. With no rate the entry counts its minutes and
is worth nothing yet. `billing` (not billable, to bill, drafted, billed) is read from the entry's document, never
stored; an entry on an issued document is neither changed nor trashed (409 `entry_billed`); a document in the trash
holds nothing. An entry of a practice in the trash is neither listed nor counted (the queries ask for a live
practice; nothing is written on the entries). Amounts, durations and dates are `personal; confirm`, the member
`personal; never`, a description `pseudonymisable`: no message repeats one. An amount is `v.money`: at most one
billion euro (10^11 cents), lower than Work's other amounts (`v.cents`) because these are summed by the database,
and a sum past 2^53 is an error Prisma throws (P2023), which turns every page that totals them into a 500 (91 rows
at `v.cents`' bound, measured through the routes; ninety thousand at this one); an hourly rate is `v.hourlyRate`.
A zod refinement runs on fields that failed their own rule too: one that computes on a day checks `v.isDay` first,
or a date that is not one becomes a 500 (`hoursQuerySchema`, `rangeQuerySchema`).

## Fixed fees, kinds of expense, the firm's tax settings

The billable event (T169, `docs/superpowers/specs/2026-12-13-work-contabilita-design.md` §2, §3.1). An entry may be
a **fixed fee** (`kind: 'fee'`): an amount, no minutes, no rate; it counts with the time (`Accounts.timeCents`, and
`feesCents` for its part). An expense has a kind, `exempt` (advanced in the client's name, art. 15 d.P.R. 633/1972;
the default, and how a row written before reads) or `taxable`. A practice has `billingMode`; the organisation holds
the tax regime, the percentages a document starts from (basis points; the regime and the percentages are
`personal; confirm`), the default billing mode and `timeTracking`. Its local migration rebuilds `work_entries` and
`work_practices` **by hand**, from `init.sql`'s DDL: SQLite adds a column but not a CHECK, and the new kind needs one.

## Quotes, cancelled documents, insolvency data

The firm's own workbook (T199, `docs/superpowers/specs/2026-12-17-work-firm-workbook-format-design.md` §5, plan
`docs/superpowers/plans/2026-12-17-work-firm-workbook-format.md`). A **quote** is `WorkQuote` (`service/quotes.ts`,
`/quotes`), apart from the fee documents so that no total of theirs meets it; numbered `PP-001` per register; after
each write the practice's `quoteStatus` and `quoteAmountCents` become its latest live quote's. A fee document names a
proceeding (by code), a due day and a responsible member, and may be **cancelled** (`POST …/cancel`): it keeps its
lines and counts nowhere, its entries leave it, and only a reopen (to a draft) changes it. An insolvency proceeding's
own data is `WorkInsolvency` (`service/insolvency.ts`, `/proceedings/:code/insolvency`, written whole by `PUT`). An
event's channel may be `unep` or `other`, and `receiptsAnomaly` raises `receipt_anomaly` on a telematic filing or a
PEC. A party's role may be `trustee` («Curatore»).

## A document's lines, advances, withholding

A document's lines (T169, `docs/superpowers/specs/2026-12-13-work-contabilita-design.md` §3, §4; `src/work/taxLines.ts`, pure, held to mcp-legal-it's
`fattura_avvocato` and `nota_spese` to the cent). `describe` in `service/feeDocuments.ts` computes a draft's lines
from its entries (the fee is time and fixed fees, or the lawyer's `amountCents`; expenses are lines of their own) and
the firm's settings, its own percentages first; **issuing writes** them (`linesJson`, `totalCents`, `netCents`, the
regime and the percentages) and they are never recomputed. The withholding is a switch on each document (C3).
`issuedCents` sums the totals, `outstandingCents` the nets less what came in; a document issued before the lines has
one amount for both. An advance's document is asked by its net (`feeForNet`; 400 when the stamp's jump makes that
net impossible). A draft deducts what is left of each issued advance of its practice, the oldest first, up to its
fee; issued, it writes what it took (`deductionsJson`) and adds it to the advance's `settledCents`, kept on the
proforma of an advance's pair so the pair is one advance; reopened, it gives back exactly that. An invoice that
follows a proforma bills what the proforma deducted and takes nothing itself. 409 `advance_settled` on reopening an
advance something deducted from. An issue may name the `totalCents` and `netCents` the page showed: 409
`fee_document_changed` when the firm's settings or the advances moved them. `/views/balances`: by recipient.

## Fee documents, collections and the totals

Fee documents, collections and the totals (`docs/superpowers/specs/2026-12-07-work-time-fees-design.md` §4–§6; `service/feeDocuments.ts`, `collections.ts`,
`accounts.ts`). `/fee-documents` (50 a page, the drafts first; `state` is read, so it filters a page's own rows and
a page may be short while more follow), `/fee-documents/:id` with `take`, `issue`, `reopen`, `restore`;
`/collections` (100 a page, with `totalCents` of all the filter finds); `/practices/:code/accounts`,
`/views/to-bill`, `/views/fees`, and `accounts` in `/views/practice/:code`. A draft's amount follows its entries
until the lawyer writes his own; **issuing writes** the amount on the document and the applied rate on each of its
time entries, so neither moves again; reopened, it is a draft with what it was issued with. **On an issued document
an entry follows no rate but its own** (`appliedRate`'s `billed`, in `money.ts`; the three places that value an
entry pass it: `serializeEntry`, `describe`, `accounts.ts`): one that had no rate at the issue stays without one,
worth nothing while issued and following the rates again once reopened. No zero is written for it: a zero is the
lawyer's own, and would outlive the reopening. With something missing the issue writes nothing and answers 409
`fee_document_incomplete` with `missing` (the one refusal with a third key: the route builds it, `AppError` carries
no payload). **A write on an entry of a live draft is a write on the draft** (`touchDraft` in `entries.ts`): changed,
trashed or made not billable, the entry gives its draft a new version, so that an issue naming the version a page
read never writes an amount the lawyer did not see. What was collected and where a document stands (`state`) are
read, never stored, from the documents and the collections alone (`standingOf` in `feeDocuments.ts`: what a
`FeeDocumentRef` needs, so a page of entries reads no entry of the documents it names); `describe` adds the entries
for a card and a list row.

### Proforma and invoice; the totals

**A proforma and its invoice are two records of
one request (G-689)**: the invoice starts as the proforma's copy, has no entries of its own (it reads the
proforma's), counts what the proforma collected, and once it is issued the proforma is `invoiced` and is left out
of `issuedCents` and of what is outstanding, in `accounts.ts` as in the months of `/views/fees`: a total that sums
documents skips a proforma an issued invoice follows, or it counts the request twice. «Da fatturare» is what the
entries are worth (to bill or on a draft); «Emesso» is what the issued documents say: two numbers, never
reconciled. The totals are read in groups by the database (`groupBy` on practice, member, rate, minutes) with a
relation filter for the live practices, never with a list of ids. The number is the practice's code and the
highest `seq` of its documents plus one, the trash included: nothing deletes a document's row, so a number is never
given twice. `drafts` (a practice's accounts, `/views/to-bill`) are the drafts that take entries: an invoice that
follows a proforma is not offered. A recipient is a subject of the address book: one a live document of a live
practice names is in use (409 `subject_in_use`; the refusal says what names it only when that is in the session's
register), a merge moves the documents to the surviving subject, and a practice back from the trash brings its
documents' recipients back, as a party's. No message repeats a reason, a note or a recipient; the log names a
document and a collection by their practice's code, and holds each entry that joins or leaves a document and each
rate the issue writes (`logChangesOf`, one write for many rows), the document by its number.
