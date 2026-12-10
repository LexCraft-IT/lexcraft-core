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

## PR 8 — reading and import with a preview (spec §5.2, §5.10, §7.2)

**No schema change.** One runtime dependency, `saxes` 6.0.0 (ISC; it brings `xmlchars`, ISC). A change log row of an import
has the source `import`, which the local CHECK already allows (`excel` would need a migration).

1. **`read.ts`** (pure): only `.xlsx`; `.xlsm`, `.xlsb`, `.xls` refused with their reason, by the name and by the content
   (`vbaProject.bin`, a macro content type, `workbook.bin`, an OLE header); a file over 20 MB refused; a file of no bytes
   refused as «non disponibile».
   - The archive is read with fflate's streaming `Unzip` fed 16 KB at a time, counting the entries as their headers are met
     (at most 2,000) and the bytes as they come out (at most 200 MB), never trusting a size a header declares.
   - **The parser is `saxes`.** It fetches nothing and knows only the five predefined entities and numeric references, so an
     entity declared in a DTD cannot expand. A DTD is refused twice: before parsing, a part whose text holds `<!DOCTYPE` or
     `<!ENTITY` (in any case) is refused; and the parser's `doctype` event is an error. Only UTF-8 is read.
   - Values only: shared strings, inline strings (rich text joined, phonetic runs left out), numbers, booleans, errors; a
     number is a date only under a date number format (the styles' built-in and custom formats; the 1904 calendar too). A
     formula is never evaluated: its cached value is kept apart, for the cross-check of PR 9, and an input cell with a
     formula is a problem of its row (LibreOffice's `TRUE()` boolean is the one formula taken, for its cached value).
2. **`rows.ts`** (pure): sheets found by name, columns by header text (`findColumns`); a missing required header makes the
   sheet unreadable and lists what is missing. Each input cell is typed (the PR 7 Italian labels back to values; day from a
   date number or `AAAA-MM-GG` or `GG/MM/AAAA`; money to the cent, Italian text accepted, a third decimal refused). An empty
   cell clears a field that can be cleared, leaves one that cannot (status, type, title, booleans), and a column the sheet
   lacks touches nothing. Codes are upper-cased and trimmed; a row without one is «senza codice», never guessed.
3. **`plan.ts`**: each row is create, update (field by field, before and after), unchanged, conflict (a code twice, in the
   trash, used before, under another parent) or invalid (a cell that cannot be read, a schema's refusal, a link to nothing).
   The pane's checks run to a fixpoint over the events: the proceeding exists or is created in the same import; a computed
   event has an origin and a rule and no date by hand; the origin carries a date by hand and sits in the same practice; the
   rule exists. Conflicts and invalid rows are skipped and counted; what depends on one is invalid in turn. Nothing is
   deleted. A rule imported arrives `imported` and unvalidated, and the preview says so; computed columns are never input.
   - **States an event is born in.** A new event is made `to_do` (or `draft`), then its state is written by a write of its own:
     `done`, `filed`, `accepted`, `not_due` as for any update. `held` and `postponed` are accepted on import **as facts the
     register recorded**, written directly, without the hearing's action and without its side effects: no new event, no date
     changed, no task. The preview marks each such row «Stato importato senza l'azione dell'udienza». Without this an export of
     a real register could not be brought back, and the terms computed from a held hearing would fall with it.
   - **Codes** are checked as rows, not as the import: an event's format (`E-0001`), and at most six digits after the prefix
     for every kind of code, so that the next code the app gives (the highest plus one) is computed exactly.
   - **The diary has no code, so an import only adds** (decided here, conservatively): an entry is already there when the
     practice has one with the same day and the same text (the author does not count); it is then left alone, and one that is in the
     trash is a conflict, never brought back. An entry of the file is never an update and nothing of the diary is deleted.
   - **People and parties** (decided 8 December). A member column (a practice's responsible and collaborator, an event's
     responsible, a diary entry's author) holds a name, matched to a live member of the firm (the same name ignoring case, or the
     short name); an unknown or ambiguous name, or a member who left (unless the row already has them), refuses the row with its
     reason in the preview, an empty cell is none (a diary entry the file gives no author has none), and an import never creates
     a member. The parties are read only: the old columns (Cliente, Controparte, Avvocato controparte, PEC avvocato controparte,
     Giudice) are ignored with a warning on the sheet's report, and «Parti (calcolato)» is never input. The event's own task (the
     impegno) is made by the event's write (`createEventRowIn`) and is no row of the workbook.
4. **`applyOps.ts`, `import.ts`**: `POST /excel/import/preview` (no body, no query: a path is a 400) asks the shell for the
   file (`mode=open`), reads it once (`importFile.ts`: no symbolic link, a regular file), plans it, dry-runs the plan in a
   transaction that is rolled back, and holds it 15 minutes, one at a time, with the SHA-256 of the file's bytes.
   `POST /excel/import/:previewId/apply` takes the preview out of the store, compares the register's fingerprint (id and
   version of every row an import can touch) with the preview's (409), and runs the plan in one transaction through the
   services (`createPracticeIn`, `createEventRowIn`, `updateEventIn`, …), which keep versions, change log (source `import`, through
   `writingFrom`), the members' guards and recomputation. Unknown, expired,
   another user's or applied: 404. A refusal midway: 409 naming the row, nothing written.
   **Review hardening.** The reader bounds the work as well as the bytes (nesting 64, 32 sheets and no shared part, 50,000
   rows counted empty ones too, 500,000 cells, number formats read linearly, rows and cells in order and once each, no entry
   named twice); the plan is keyed by row, not by line; a plan of more than 3,000 writes (6,000 at first: too slow on a slow machine) is blocked (one 30 s transaction; 1.5 ms a write on a fast laptop, up to 6 ms on a slow machine) and a transaction that still expires is a 409 with a fixed text;
   the dry run lists the dates the import moves without the file naming them (`indirectDates`) and every update of a date,
   origin, rule, override or state; a recorded `postponed` closes the event's own task; a diary entry already there is
   unchanged whoever wrote it; a hidden sheet is a warning.
5. **Tests** on workbooks built in the tests: the round trip changes nothing, every check and each refusal, the bombs (too
   many entries, too many bytes, lying headers), DTD and XXE, a zero-byte file, a path in the body, a stale and an expired
   preview, atomicity (a failure at the last operation), and the exchange in `npm run local:flow`.

### The shell's line for the import (M2)

```
stdout  LEXCRAFT_PICK id=<uuid> mode=open name=<base64 of "LexCraft-registro.xlsx"> ext=xlsx
stdin   pick id=<uuid> path=<base64 of the UTF-8 absolute path>
stdin   pick id=<uuid> cancel
```

The same answers as for `mode=save`; the shell opens its native «Open» dialog for an existing file, offering `.xlsx` only
(`name` is a hint it may ignore). A macro or binary workbook (`.xlsm`, `.xlsb`, `.xls`) is refused by the server with its
reason, not by the shell.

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
