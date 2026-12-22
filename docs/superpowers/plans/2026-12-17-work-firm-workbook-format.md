# Plan: export and import in the firm's own workbook format (T199)

Spec: `docs/superpowers/specs/2026-12-17-work-firm-workbook-format-design.md`, with the owner's answers of 17 December.
Pull requests in this order; each with tests on synthetic «[PROVA]» data, never the firm's file, an independent review,
green CI, then a merge commit.

## Decisions taken while planning (low impact, explained in one line each)

- **A quote is a table of its own, `WorkQuote`, shown in «Contabilità».** The fee documents carry lines, entries,
  advances and the accounts' totals; a quote in the same table would have to be left out of every one of those queries.
  Answer 2 asks for a document «Preventivo» in the accounting: it is one, in its own table.
- **A quote's number is the firm's code, `PP-001`, one counter per register**, as the template numbers them, so a
  re-import finds the same quote.
- **The practice's quote status and amount are written by the quote service**: on every write of a quote of the
  practice, its latest live quote (by date, then number) sets them. A practice with no quote keeps what was typed. The
  practice's quote status gains `rejected` («Rifiutato»).
- **The fee document gains `responsibleMemberId`**, which the template's «Responsabile» column needs and the spec's §5
  table left out; without it the column would be lost.
- **A cancelled fee document** (`cancelled`, «Annullata») counts nowhere: not in what is due, not in what is billed. It
  keeps its number, lines and totals; its entries leave it and are to bill again; what it deducted goes back to each
  advance. Only an issued document is cancelled, under a reopen's conditions (no invoice following it, no collection, no
  advance already deducted); it takes no change but a reopen, which makes it a draft. The list shows it when asked
  (`state=cancelled`).
- **A document and a quote name their proceeding by code** (`proceeding: "P-001-A"`), as every route does: a page
  never sees a proceeding's id.
- G-687 said a document has no payment deadline; the owner's answer 4 of 17 December adds «Entro il» (`dueOn`). It
  raises nothing of its own in the app: the firm's workbook computes its alarm.
- **«Incassate» of a proceeding** stays the spec's yes or no reading of `costsCollectedCents`; no new field.

## PR A — core: the model (migration reserved to T199 by Alfred, 17/12)

One local migration, `work_firm_workbook`, written by `npm run local:migration` after `local:schema`, read by hand:

| Table | Change | Rebuild |
| --- | --- | --- |
| `work_events` | `channel` CHECK gains `unep`, `other`; new `receipts_anomaly` boolean, default false | yes (CHECK) |
| `work_parties` | `role` CHECK gains `trustee` | yes (CHECK) |
| `work_practices` | `quote_status` CHECK gains `rejected` | yes (CHECK) |
| `work_fee_documents` | `status` CHECK gains `cancelled`; new `proceeding_id` (FK, SetNull), `due_on`, `responsible_member_id` (FK, SetNull) | yes |
| `work_quotes` | new: `register_id`, `practice_id`, `proceeding_id?`, `number`, `seq`, `date?`, `description?`, `amount_cents?`, `status` (`to_do`, `sent`, `accepted`, `rejected`), `due_on?`, `responsible_member_id?`, `notes?`, version and dates; unique (`register_id`, `number`) | new |
| `work_insolvencies` | new, one per proceeding: `register_id`, `proceeding_id` (unique), `procedure_type?`, `rank?`, `claim_status?` (the template's eight states), `notes?`, version and dates | new |

Every field classed (`/// class: …; mirror: …`), CHECKs in `checks.sql`, `NOT_IN_WORKBOOK` and the classes test updated.
`tests/local/workMigration.test.ts` takes a file of every earlier release through it; the rebuilt tables are held to
their rows value by value, as the subjects' migration is. T189's branch (`feat/editor-drafts`, not pushed) touches
`work_documents`, `work_document_versions` and a new drafts table: no table in common; both add a back-relation to
`WorkRegister` and `WorkMember`, so the branch that merges second regenerates its migration (server CLAUDE.md).

Services and routes:

1. Events: `channel` takes the two new values; `receiptsAnomaly` read and written; the PEC receipts alarm skips
   `unep` and `other`, and says «Anomalia nel deposito» on an anomaly.
2. Parties: the role `trustee` («Curatore»), default side `neutral`.
3. Fee documents: `proceedingId` (a proceeding of the same practice), `dueOn`, `responsibleMemberId` (a live member);
   `POST /fee-documents/:id/cancel` and its reopen; the accounts and the states leave a cancelled document out.
4. Quotes: `GET/POST /quotes`, `PATCH`, trash and restore, as the fee documents' routes; the practice's quote fields
   follow the latest.
5. Insolvency: `GET/PUT /proceedings/:id/insolvency` (one per proceeding), trash with the proceeding.
6. The contract types (`contract.ts`), the change log (every field, source as given), the practice folder where it
   shows these rows.

Tests: each service its own; the migration; the classes.

## PR B — web: the additions on the pages

Event: the two channels and the anomaly. Party: «Curatore». Contabilità: quotes beside the documents, a fee document's
proceeding, due date, responsible and «Annulla». Proceeding: a block «Procedura concorsuale» on a proceeding of type
«Concorsuale». Browser pass at 390 px and dark theme.

## PR C — core: the firm's layout and the in-place writer

`excel/firmLayout.ts` (spec §2), the format recognition (§1), `excel/inPlace.ts`: read the archive under the reader's
limits, rewrite input cells of named sheets keeping styles, drop formulas' cached values, `fullCalcOnLoad`, copy the
rest byte for byte. Then `excel/lengthen.ts` (spec §6.4): the formula tokenizer, fill-down translation, the range,
name, validation, conditional format and autofilter updates, every «stop» case. Synthetic template built in the tests.
The by-hand proof on the firm's empty template (1,000 → 3,000 rows, LibreOffice headless) is run once, outside the
repository, and reported in the pull request by counts.

## PR D — core: the import in the firm's format

The plan and apply of `import.ts` for the firm's layout: rows of the six input sheets and the support sheets, parties
(spec §3), the names waiting for a choice (§4, a new field of the preview and of the apply's body), quotes, fee
documents and collections, insolvency. Dry run, one transaction, nothing logged but counts.

## PR E — core: the export into the template

The template chosen in the shell's dialog and remembered; the rows; the date cross-check (the template's engine in
TypeScript, tested on the template's own «Prova un calcolo» cases written as synthetic cases); the report.

## PR F — web: «Importa» and «Esporta nel formato dello studio»

The button on Pratiche takes a dossier's JSON or a workbook in either format; the preview names the format, lists the
names of §4 with «Crea persona», «È già…», «Lascia vuoto»; the export's report.
