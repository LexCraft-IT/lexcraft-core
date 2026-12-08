# Work in three levels — stage «Excel»: export, import, the linked workbook

Plan for `docs/superpowers/specs/2026-11-28-work-three-levels-design.md` (accepted on 2 December 2026), its §5 and the
stages 4 to 6 of its §9, after stages 1 and 2 (`2026-12-02-work-three-levels-stage1.md`). Local mode only. Each pull
request goes into `develop` of lexcraft-core with its tests and an independent review; none is merged by its author.
The practice folder (§8, stage 3) is in other pull requests and is independent of these.

## Pull requests

| PR | Branch | Base | What |
|---|---|---|---|
| 7 | `feat/work-excel-export` | develop | the layout, the writer of a new workbook, the shell's pick channel, `POST /excel/export` |
| 8 | `feat/work-excel-import` | 7 | reading with limits, import with preview |
| 9 | `feat/work-excel-link` | 8 | the linked workbook both ways: `WorkExcelLink`, snapshots and file versions, in-place edit, log sheet, divergence, «Riallinea con Excel», branches, locked files, synced folders |

PR 8 and PR 9 stack on PR 7: they reuse `layout.ts`, the pick channel and the atomic write.

## PR 7 — the export (spec §5.1, §5.8, §5.10)

**No schema change.** One runtime dependency, `fflate` 0.8.3 (MIT, no dependencies of its own); one development
dependency, `exceljs` 4.4.0 (MIT), which only the tests use, as an independent reader. A heavy workbook library never
loads in the runtime path: SpreadsheetML is written by our own code, so PR 9's in-place edit uses the same stack.

1. **`src/work/excel/layout.ts`** (pure): the sheets Pratiche, Procedimenti, Eventi, Diario, Regole, Festivi, Elenchi and
   Registro (on request), each with its header row (1) and its Italian headers.
   - Every column is input or computed, typed (text, day, time, datetime, integer, cents shown as euro, boolean),
     required or not. A computed header ends with ` (calcolato)`; the log sheet, which the app alone writes, has none.
   - Columns are found by header text (`findColumns`), never by letter; the Italian text of each fixed list goes both ways
     (`labelOf`, `valueOfLabel`); day, time and money serials are here (`dayToSerial`, `serialToDay`, …).
   - Derived from the model: a test fails on a field of a Work model that is neither a column nor on `NOT_IN_WORKBOOK`.
     Tasks and task templates are not in the workbook (§2.8), the task that IS an event (the impegno's own task) least of
     all: the event is its row. The link to a dossier is not either: a practice is its code.
   - **People and parties** (spec `2026-12-03-work-soggetti-members-design.md`, decided 8 December). The firm's members (a
     practice's responsible and collaborator, an event's responsible, a diary entry's author) are written by NAME in an
     input column; the rule's validator likewise, read only. The parties are written read only: the practices sheet has one
     computed column «Parti» («Cliente: name; Controparte: name»), the proceedings sheet the same for the proceeding's own
     parties (the judge). The old columns Cliente, Controparte, Avvocato controparte, PEC avvocato controparte and Giudice
     are gone; the old text fields and the member ids stay on `NOT_IN_WORKBOOK`. The change log sheet shows a member by
     name, never by id, and the session's member as «Autore».
2. **`xlsx.ts`**, **`csv.ts`**: the writer (values only, inline strings, serials, deterministic) and the CSV helper that
   prefixes OWASP's list (`=`, `+`, `-`, `@`, tab, CR, LF and the full-width forms).
3. **`data.ts`**, **`export.ts`**: the live rows of the main register, the computed columns from the views' own code, the
   members by name and the parties in their cell, the log sheet from `WorkChange` (not the task templates') when asked.
4. **The shell's pick channel** (`pick.ts`, `file.ts`; spec §5.8), the exact lines below. `src/local/main.ts`'s one reader
   of stdin hands the `pick` lines to it.
5. **Routes:** `GET /api/work/excel` answers `{ linked: false, export: true }`; `POST /api/work/excel/export` takes
   `{ includeLog?: boolean }` and nothing else (any other key, a path above all, is a 400) and answers
   `{ written: true, name }`, the base name only. 409 «Esportazione annullata.» on a cancel, 409 «Nessun file scelto.»
   after five minutes, 409 while another pick is pending, 409 for a path that is not absolute or not `.xlsx` or a target
   that is a symbolic link, 503 when there is no shell to ask.
6. **Tests:** layout, writer (read back by `exceljs` and as raw parts), CSV, the channel with a fake stdin and stdout, the
   atomic write, the routes on the local file, a LibreOffice check (skipped without `soffice`), and the exchange in
   `npm run local:flow`. The check by hand in Excel is still to do, on Windows and macOS, as the spec says (§5.3).

### The shell's lines (M2: lexcraft-app)

```
stdout  LEXCRAFT_PICK id=<uuid> mode=save name=<base64 of the UTF-8 suggested file name> ext=xlsx
stdin   pick id=<uuid> path=<base64 of the UTF-8 absolute path>
stdin   pick id=<uuid> cancel
```

- One line each, ending in `\n`; `<uuid>` is lowercase and the same in the answer; base64 is the standard alphabet with
  padding. One answer per request; an answer for an id that is not pending (late or invented) is ignored.
- The shell opens its native «Save as» dialog, proposes `name`, offers `.xlsx` only, and answers. The path must be
  absolute, without a `..` segment, ending in `.xlsx`, or the export fails with a 409.
- `name` is `LexCraft-registro-AAAA-MM-GG.xlsx`: it never holds a client's name.
- Only one request is pending at a time; a request unanswered for five minutes ends and a late answer is ignored.
- The stdin contract is unchanged: its end is the end of the server. The lines after the launch line (the account's access
  lines and these answers) are read by the one reader of stdin in `src/local/main.ts`, which does not consume the
  stream's end.

## PR 8 — reading and import with a preview (spec §5.2, §5.10)

1. `src/work/excel/read.ts`: only `.xlsx` (`.xlsm`, `.xlsb`, `.xls` refused with the reason); a file over 20 MB refused;
   the archive opened with `fflate`'s streaming `Unzip`, counting the bytes as they come and stopping at 2,000 entries
   or 200 MB in all, never trusting the sizes a header declares (a zip bomb).
2. **The XML parser: `saxes` (ISC, no runtime dependency beyond `xmlchars`)**, the streaming parser `exceljs` itself uses.
   It does not fetch anything and knows only the five predefined entities and numeric references, so an entity declared in
   a DTD cannot expand. A document type definition is refused twice: before parsing, a part whose bytes hold `<!DOCTYPE`
   or `<!ENTITY` is refused; and the parser's `doctype` event is an error. A test builds each case. It is added to
   `package.json` in PR 8, pinned, with its licence listed.
3. Values only: no formula is evaluated, a computed column's cached value is read for the cross-check only. Columns are
   found with `findColumns`; a missing required header makes the sheet unreadable and says which. Rows are matched by
   code; a row without a code is «senza codice», never guessed. Dates come from serials (`serialToDay`), money from euro
   (`euroToCents`), the Italian texts back to values (`valueOfLabel`). The diary has no code (§2.5): PR 8 decides how its
   rows are matched (append-only, by practice, date, author and text) and says so in its description.
4. `POST /excel/import/preview` lists the rows that would be created, updated, in conflict or invalid, with the pane's
   checks held in the model (a proceeding exists; a computed event has an origin and a rule and no hand-written date; the
   origin carries a hand-written date; the rule exists). `POST /excel/import/:previewId/apply` is one transaction. An
   import never validates a rule: a rule marked validated arrives unvalidated. The file is chosen through the shell
   (`mode=open` is added to the pick contract, announced to the porting line before the pull request is opened).
5. Tests on synthetic workbooks built in the test, never a firm's file: `.xlsm` refused, a zip bomb refused, a DTD refused,
   a zero-byte file, a formula-like text read as text, the preview's four classes, the transaction rolling back whole.

## PR 9 — the linked workbook both ways (spec §2.7, §5.3–5.9, §7.2)

**A local schema change, said plainly in the PR:** `WorkExcelLink`, `WorkSnapshot`, `WorkSnapshotRow`,
`WorkFileVersion` with their classes (§11.1), a local migration (`npm run local:migration`), the fork's snapshot id
of `WorkRegister` made a relation. The migration is reserved in the owners' coordination register before the branch.

1. The link: `POST /excel/pick` (through the shell), `GET /excel`, `DELETE /excel` (unlink, nothing deleted). The path is
   kept as the shell gave it; later requests name the link, never a path.
2. **In-place edit**, never a rewrite: open the archive, edit only the XML of the sheets it writes and only the cells of
   input columns (inline strings, numbers, date serials), never a cell that holds a formula, set the workbook to
   recalculate on open, copy every other part byte for byte. New rows go in the first row whose input columns are all
   empty; a full sheet is refused. The log sheet appends its rows.
3. **Divergence:** the SHA-256 fast path, then the read of the input values against the last snapshot and the change log;
   the eight cases of §5.5; checks at start-up, on focus, before every write, every five minutes and on the folder
   watcher's hint.
4. **States and «Riallinea con Excel»:** the `excel` register read-only, the row-by-row choices, the `branch` register at
   the first write after the warning, the three-way merge, codes born on both sides as a conflict, nothing deleted
   without asking (more than five rows asks again).
5. **The file open in Excel and the atomic write** (`file.ts`, reused): a locked file queues the writes, a change between
   check and rename abandons the write, the replaced version is kept (the last 20, and one per day for 30 days).
6. **Synced folders:** a zero-byte or missing file is «unavailable», never an empty workbook; a «conflicted copy» is found
   and shown; the warning before linking inside a synced folder (G-634).
7. Tests of spec §10 «The workbook» and «Divergence», and the hand check of Excel and LibreOffice that spec §5.3 asks for.
