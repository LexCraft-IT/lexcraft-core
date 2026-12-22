# Work: the workbook, LexCraft's and the firm's

## LexCraft's layout and the export

The workbook of Work (spec §5, `src/work/excel/`; this stage is the export, plan
`docs/superpowers/plans/2026-12-03-work-excel.md`). `layout.ts` is LexCraft's own layout, pure: the eight sheets
(Pratiche, Procedimenti, Eventi, Diario, Regole, Festivi, Elenchi, and Registro only on request), the Italian
headers, each column input or computed (a computed header ends with ` (calcolato)`, a read-only sheet carries no
suffix), typed (text, day, time, datetime, integer, cents shown as euro, boolean) and required or not, with the
Italian text of each fixed list, `findColumns` (columns found by header text, never by letter), and the serials
(a day is Excel's date serial, with its 1900 quirk). Every scalar field of the models is either a column or on
`NOT_IN_WORKBOOK` (`tests/work/excelLayout.test.ts`): a new field of a Work model is placed in the same change.

### People, parties and tasks in the workbook

Tasks are not in it (the task that IS an event, `Task.isEventTask`, least of all: the event is its row). People are
written by name: a practice's responsible and collaborator, an event's responsible and a diary entry's author are
input columns marked `member` (the id on the model, `responsibleMemberId` and so on, the name in the cell; a diary
entry that came as a written name shows that name), a rule's validator is a read only name. The parties are one
computed column «Parti» on the practices sheet («Cliente: name; Controparte: name») and on the proceedings sheet (the
proceeding's own, the judge), read only: the old columns Cliente, Controparte, Avvocato controparte, PEC and Giudice are
gone, the old text fields are on `NOT_IN_WORKBOOK`, and the parties change in the app only. The log sheet shows
a member by name, never by id.

### Writing the file; CSV

`xlsx.ts` writes a new workbook from rows: SpreadsheetML by hand, zipped with `fflate`, values
only (no `<f>` anywhere), text as inline strings (never a formula; a text that starts like one also gets the style
flag `quotePrefix`; Excel's `_xHHHH_` escape is itself escaped), dates as serials under a date format, the same bytes
for the same rows (fixed zip timestamp, no date in the properties). `csv.ts` prefixes OWASP's list (`=`, `+`, `-`,
`@`, tab, CR, LF, the full-width forms) in any CSV; nothing writes a CSV yet. `data.ts` reads the live rows of the
main register in the layout's terms (the computed columns by the views' own code), `export.ts` is the route's
service.

### The file is chosen by the shell; routes

The file is chosen by the shell, never by the page: `pick.ts` writes `LEXCRAFT_PICK ...` on stdout and
waits for the shell's `pick id=<uuid> path=<base64>` or `pick id=<uuid> cancel` on stdin (the exact lines are in
`src/local/main.ts`'s header); one request at a time (409), five minutes (409 «Nessun file scelto.»), a cancel is a
409 «Esportazione annullata.»; `file.ts` writes only that file, absolute and `.xlsx`, through a temporary sibling
that is flushed and renamed, never through a symbolic link, with fixed messages that name no path. Routes:
`GET /api/work/excel` (`{ linked: false, export: true, import: true }`) and `POST /api/work/excel/export` (`{ includeLog? }`, a
strict body: a path or any other key is a 400; answers `{ written: true, name }`, the base name only).

## The import

The import (spec §5.2, §5.10; `POST /api/work/excel/import/preview`, then `.../:previewId/apply`, both with an empty strict
body): `read.ts` reads the bytes of an `.xlsx` under limits enforced while inflating (20 MB, 2,000 entries, no entry named twice, 200 MB
inflated, counted from what comes out of fflate's streaming `Unzip` fed 16 KB at a time, never from a header), refuses a
macro or binary workbook and any part that holds `<!DOCTYPE` or `<!ENTITY` (checked as text before `saxes`, ISC, parses it;
its `doctype` event is an error too), bounds the work as well as the bytes (elements nested at most 64 deep, at most 32 sheets and
none sharing a part, 50,000 rows counted even when empty and 500,000 cells, a number format code read in one linear pass up
to 255 characters, rows and cells in order and once each or the file is refused), reads values only (a formula's cached value is kept apart, never taken for an input).

### Rows, plan, apply

`rows.ts` finds the sheets and columns by name and header text and types each cell (dates only under a date number format,
Italian list texts back to their values, a cell that cannot be read is a problem of its row); `plan.ts` classifies each
row against the register (create, update with field-level before and after, unchanged, conflict, invalid) and runs the pane's
checks to a fixpoint; `applyOps.ts` writes the plan through the services' `…In(tx)` variants in one transaction, every
change log row `import` (`writingFrom` of `author.ts`, whoever the session's member is), after comparing a fingerprint of every row it can touch (id and version) with
the preview's (409); `import.ts` holds one preview for 15 minutes (`workNow`), runs the plan once as a dry run that is
rolled back (a refusal of the services is a `blocking` entry and `canApply` false), and takes the preview out of the store
before applying. The file is chosen by the shell (`mode=open`), read once through `importFile.ts` (no symbolic link, a
zero-byte file is «non disponibile»). Never deleted, a rule imported is `imported` and unvalidated, a computed column is
never input, a diary entry is added only when the practice has no entry with the same day and text (one in the trash is a
conflict).

### People, parties and events in an import

People are names: a member column (a practice's responsible and collaborator, an event's responsible, a diary
entry's author) is matched in `plan.ts` to a live member of the firm by `nameKey` (the same name, case ignored) or the
member's short name; an unknown or ambiguous name, or a member who left the firm (unless the row already has them),
refuses that row with its reason, an empty cell is none (a diary entry the file gives no author has none, not the
member who runs the import), and an import never makes a member. The parties are the app's: the old columns Cliente,
Controparte, Avvocato controparte, PEC avvocato controparte and Giudice are ignored with a `warnings` entry on the sheet's
report (`RETIRED_COLUMNS` of `rows.ts`) and «Parti (calcolato)» is a computed column; no subject and no party is written.
An event is made through `createEventRowIn` (the page's own door without the page's answer, five queries an event the import has no use for), so it has the task that IS it as any event does, its position in the practice's list counted once per dossier (`positions` of `createEventTask`) instead of one `max` over the dossier's tasks per event; a computed event whose origin the app's own events (not in the file) compute from is refused as a row; the
workbook has no task row and the import never writes one. The preview's fingerprint covers the members too.

### The dry run's report, bounds, time limits

The dry run also lists:

- the dates the import moves without the file naming them (`indirectDates`: code, day before, day after);
- the next checks it makes (`nextChecks`, G-721): a check that repeats, closed by the file, gives the next one as in the
  app. The states of the checks are written after every other operation, and the new check's code is past every one the
  file names, on a skipped row too; it has a note on the row that closes it, is counted apart in the result, and an apply
  that would make another one is a 409;
- an update of a date, an origin, a rule, an override or a state, always, past `MAX_REPORTED` too.

A plan of more than `MAX_OPS` writes (50,000, a bound against abuse far above a firm's register) is blocked. Since T199
the apply is still ONE transaction, all or nothing, whose time limit grows with the plan: `transactionMs` = 30 s and
15 ms a write, at most ten minutes, measured at about 1.5-2 ms a write. The dry run has the same function, fed with
`dryRunWrites`, an upper bound (2 + 3 × the names of the party cells, split on «;», for each row) since its plan is made
inside the transaction. A transaction that runs out of its time is a 409 with a fixed text (`isTransactionExpired`). A
hidden sheet is a warning.

### While an import holds the database: `busyGate`, 503 `work_busy`

The one SQLite connection is busy during an import, and its lock is a FIFO queue with no time limit, in which a request
waits already in the session and the limiters. So `busyGate` (`work/busy.ts`, mounted first on `/api` in `app.ts`, through
`local/work.ts`, after the online sections and the sign-in routes it never needs to hold) answers every request that reads
the database (Work, tasks, dossiers, notes, highlights, notifications…) 503 `work_busy`, «Importazione in corso: riprovare
tra poco.», at once while the import (the dry run or the apply) is inside its transaction, before the page's 30 s timeout,
writing nothing; all but `GET /api/health` (the sources are asked of the Python API by the page, not through this server).
`TX_OPTIONS.maxWait` is 20 s for ordinary requests (the import's own transactions keep 30 s), and a start-P2028 past it is
the same 503 from `inWork`, saying «Importazione in corso» only while an import runs and «L'archivio è occupato: riprovare
tra poco.» for any other long transaction; the page says «Importazione in corso…».

### States, codes, dependencies, tests

A new event is made `to_do` and its state written after; `held` and `postponed` are taken as recorded facts, without
the hearing's action. A code has at most six digits after its prefix (`codeWasGiven`, which an import asks once per row, is two
indexed lookups).
`src/local/work.ts` reaches the picker with a loose `require`; `src/local/main.ts`'s one reader of stdin hands it the
`pick` lines the access holder does not take. Runtime dependencies: `fflate` 0.8.3 (MIT) and `saxes` 6.0.0 (ISC, with `xmlchars`); development only: `exceljs`
4.4.0 (MIT), the independent reader of the tests. `tests/work/excelLibreOffice.test.ts` converts an export with
`soffice` and runs only where it is on the PATH; Excel itself is checked by hand.

## The firm's template, edited in place

The firm's template (T199, spec `2026-12-17-work-firm-workbook-format-design.md` §6) is edited in place by pure modules, never
loaded and saved by a library: `ooxml.ts` (the archive's parts, a scanner that gives each element's offsets, edits as «replace
these characters»), `inPlace.ts` (`writeInPlace`: only the cells a plan names change, a cell keeps its `s`, text is an inline
string with a `quotePrefix` copy of the style when it looks like a formula, a cell holding a formula is never written and is an
`InPlaceRefusal`, `fullCalcOnLoad` is set and the calc chain dropped, every other part is copied byte for byte), `formula.ts`
(an A1 tokenizer and `fillDown`) and `lengthen.ts` (`lengthenWorkbook`: an input sheet is given the data and a fifth more rows
to the next hundred, by copying its last prepared row, moving every range over it in every sheet, name, validation, conditional
format, autofilter and chart; what it cannot read with certainty is a `LengthenStop` with an Italian message, and nothing is
returned). `read.ts`'s `openArchive` is the one place that opens an archive under the limits. Their tests build a synthetic
template in code (`tests/work/support.firmTemplate.ts`), never a firm's file.

## The import of the firm's own workbook

The import of the firm's own workbook (T199, PR D, spec `2026-12-17-work-firm-workbook-format-design.md` §1–§8): `recogniseFormat`
(`firmLayout.ts`) tells the firm's format from LexCraft's by the header rows (row 2 of Pratiche, Procedimenti, Eventi), never by the
file's name, and both at once is `excel_unknown_format`. `firmLayout.ts` declares the firm's sheets and columns by header text (Regole
and Festività have theirs in row 3, Liste in row 1, read by column: `firmRows.ts`); `firmPlan.ts` plans them: the sheets both formats
have through `plan.ts` with the firm's layout (the plan functions take a layout and, for practices and proceedings, hooks for the
parties), the parties in `firmParties.ts` (the rules of `subjects_from_names`: cells split on «;», the n-th PEC to the n-th lawyer, the
search name, a name that is several subjects of the address book is asked), «Preventivi e parcelle» (a quote with `quotes.ts`, a fee note
written whole by `feeNotes.ts` with its one collection), «Fallimenti e passivo».

### Names that are no member; the apply

A name that is no member (a practice's responsible…)
does not refuse its row: the preview lists it (`choices.people`, with the rows that use it and, for a composite name or one that is
also a party's, the reason it is never made a member by a click) and the apply's strict body (`applyBodySchema`) says what to do for each:
create, which member it is, or leave empty; the preview itself runs the same operations with every open name left empty and every open
subject new, and rolls back. A computed event with a day in «Data» is judged against the app's computation at the write
(`settleWrittenDay`): the same day is no override. `firmApply.ts` runs the firm's own operations in the apply's transaction
(`executePlan(…, firm)`), and `firmFingerprint` adds the address book, the parties, the quotes, the fee notes, their collections, the
entries that sit on a fee note and the insolvency data to what a preview holds fixed. `tests/work/excelFirmImport.test.ts` (routes),
`excelFirmRows.test.ts` (pure).

### Rules that come from a real file

**What the owner's test of his real file settled** (T199, `fix/work-firm-import-real-file`): a row of an input sheet whose input cells are all empty
is no row (`nothingTyped` in `rows.ts`: formulas and cached values of the computed columns, and formulas of columns the layout does not know,
are not content; the parties and a rule's «Validata», typed all the same, are: `WRITTEN_ALL`), so the template's prepared rows are neither
counted nor «senza codice» — a row with any typed cell and no code still is; «Da verificare» (`Column.freeText`) is «Sì», «No», or a text
of the firm's own that reads as yes and is appended to the event's notes as a paragraph «Da verificare: …» (`keepVerifyText` in `plan.ts`:
once, and not again where the notes already hold it; the export still writes «Sì»/«No» and the notes as they are); an «Atto / evento» longer than the title's limit (300) becomes the title cut with «…» and its whole text a paragraph «Atto / evento (testo intero): …» of the notes, once (`keepLongTitle`); an origin that is a refused row of the file says «L'evento di partenza è tra le righe non importate.» (`ORIGIN_NOT_IMPORTED`), one that is nowhere «non esiste»; an event with neither a
day nor a computation is created undated, as in LexCraft's format (#994); in the firm's format only, a computed event whose origin has no day written by hand or is computed itself (a computation the template cannot make either) is created UNDATED, to verify, with a notes paragraph «Calcolo da ripristinare: dall'evento … con la regola …» (`restoreCalculation`, once; it is computed again as soon as its origin has a day), counted in the sheet's `adjustedBy` (`{ reason, rows }`, fixed texts) and said in the row's notes, not a refusal; LexCraft's format keeps refusing it; each sheet's report has `refusedBy` (`{ reason, rows }` over ALL refused rows, counted by a FIXED group text: a refusal that names a code or a name
is an `about(group, text)` and never cleaned with a pattern; the sum is always counts.invalid + counts.conflict), and each of `choices.people` a `suggested` (`create` for a name that answers for something,
`leave` for one that only wrote the diary, `null` when there is a reason).

### Fee notes, party cells, choices, insolvency

What the review of PR D settled: **a fee note is stated and amounted by the file only when it is the
file's own kind** (`ownsAmounts`, in `firmPlan.ts` and again in `feeNotes.ts`: no lines, entries, advance, proforma or deduction;
any other is a conflict, «si cambia nell'app»), a cancelled note is changed by nothing, an issued invoice keeps its number, an issued
or cancelled note has an amount above zero and a day, and a number written makes the note an invoice. The party hooks of `plan.ts`
run **after** a row's schema has passed (a subject the book registers for a refused row is one nobody creates); a party cell and its PEC
cell are read as pairs by position and deduplicated on (name, PEC); a name or a PEC the address book, and a field the fee note's or the
insolvency's schema, would refuse make the row invalid. A name with no letter or digit in a person cell is an empty cell. The
choices of the apply are settled **before** the preview is taken out of the store (`settlePeopleChoices`: a member who is gone, a short
name that cannot be given, two spellings for one member's one short name; a composite name never becomes a short name). An insolvency
row writes `insolvencyProcedure` on its practice and its «Responsabile» when the practice has none (`insolvencyPractice`, through the
practice service, logged as an import). A quote never takes the number of a fee note.

## The export into the firm's template

The export into the firm's template (T199, PR E, `POST /excel/firm/export`, body `{ changeTemplate? }`, never a path): `firmExport.ts` asks
the shell for the template (`mode=open`; once it is the firm's it is remembered in `WorkOrganisation.firmTemplatePath`, `templateMemory.ts`:
personal, never mirrored, logged or sent to the page, written without a new version of the organisation; `changeTemplate` forgets it, and a
file gone or no longer the firm's is asked for again) and for the file to save, refuses the template as the target, checks its headers with
`recogniseFormat`, discovers each sheet's columns by header text and its prepared rows, lengthens (`lengthenArchive`) every sheet the data and
a fifth more do not fit, and writes the register's input cells in place (`writeCells`: never a formula, the prepared rows after the data
emptied, every other part the template's bytes). The register is read by `firmExportData.ts`; the support sheets (Regole, Festività, Liste)
are merged with what the template has (its national holidays, courts, rules), «Persone» is the members. A computed event is written with an
empty «Data» and its origin and rule; `templateEngine.ts` is the template's own engine, the formulas of its sheet «Eventi» (Base, Grezza,
ConFer, DataCalc: the suspension by rule and proceeding, the prudent «Sì» back when the proceeding says nothing, WORKDAY over weekends and the
sheet «Festività» whatever the rule's «Se cade di festivo»), and where it gives another day than the app's the app's day goes in «Data» and the
event is in `differentDates` (codes). A fee note's «Importo totale» is its total. The report counts what the template cannot say (lists past
39 values, partial costs, several collections, court holidays, parties with no column, a code twice); the typed event keeps counts only.
`tests/work/excelFirmExport.test.ts` (routes, with a round trip through the import), `excelTemplateEngine.test.ts` (the engine, days worked
out by hand from the formulas).
