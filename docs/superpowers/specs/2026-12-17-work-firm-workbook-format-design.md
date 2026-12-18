# Work: export and import in the firm's own workbook format («scadenzario dello studio», T199)

The owner, 17 December, in his words: «quindi tutte quelle info non si possonon esportare? Mi farebb piacere se si
potessero esportare e importare in questo stesso formato», naming the empty template of the firm's register.

Today Work exports and imports one workbook layout, LexCraft's own (spec 2026-11-28 §5.1, §5.10, `excel/layout.ts`).
A firm that already keeps its deadlines in a workbook of its own keeps a different one. This spec adds that second
format, **the firm's format**, in both directions, without losing a field on the way:

- **export** fills the input sheets of the firm's template and leaves its formulas, protections, formats and
  validations alone, so that its computed views recalculate in Excel;
- **import** reads a filled workbook in that format: the parties become subjects of the address book («Rubrica»), the
  quotes and fee notes become accounting documents («Contabilità»), the insolvency sheet becomes insolvency data.

Nothing of the firm's file is in this repository: no name, no row, and not the template itself until the owner decides
(§7, question 1). Examples below are invented.

## The owner's answers (17 December)

The owner, in his words: «sì alle consigliate». So:

1. **(a)** The export writes into the firm's own template, chosen once in the shell's dialog. No template enters this
   repository, and §6.3's generated template is not built.
2. **(a)** A «Preventivo» is a document of the accounting, beside proforma and invoice, with its four states; the
   practice's quote status and amount are those of its latest quote, as the template's formulas show them.
3. **(b), changed by the owner the same day**: «e scusa togliamo il limite». No ceiling on rows: when the data do not
   fit, the export lengthens the template in the sheets that need it, with at least 20% of prepared empty rows after
   the data, and stops, naming what, when it meets a structure it cannot lengthen with certainty (§6.4).
4. Every addition of §5 goes into the model.
5. Several parties in one cell are separated by «;».

## The firm's workbook, as measured

The template is the firm's «v3», one workbook of 22 sheets. Measured on the empty template, by its structure only:

| Kind | Sheets | Header row | Data rows |
| --- | --- | --- | --- |
| Input («verdi») | Pratiche, Procedimenti, Eventi, Diario, Preventivi e parcelle, Fallimenti e passivo | 2 | 3…502, 3…1001, 3…1002, 3…1413, 3…502, 3…102 |
| Support (grey) | Regole (header row 3), Festività (row 3), Liste (row 1, hidden) | | 4…60, 4…200, 2…40 |
| Computed views («blu», protected, no password) | Settimana, Mese, Scadenzario atti, Scheda pratica, Quadro completo, Allarmi, Giudiziale, Stragiudiziale, Esecuzioni, Fallimenti, Scadenze per persona, Riepilogo persone | | |
| Text | Leggimi | | |

- **Every data row is pre-built.** An input sheet holds, on every row of its range, the formulas of its computed columns
  (60,000 formulas in all). An input cell is empty. Writing a row is filling its input cells; a row is never inserted.
- **The range is fixed.** The other sheets read each input sheet through absolute ranges (`Eventi!$A$3:$A$1002`), the
  validations too. A sheet holds as many rows as its range: 500 practices, 999 proceedings, 1,000 events. A busy firm
  fills the events in a year or two.
- **Validations are lists on Liste** (people, courts, types, rites, roles, modes, states) and on the input sheets
  themselves (a proceeding's practice, an event's origin).
- **Codes**: P- practices, P-001-A proceedings, E- events, PP- quotes and fee notes. The same as the app's, except PP-.
- **Computed dates.** An event computed by a rule has «Calcolato da (ID evento)» and «Regola» and an **empty «Data»**;
  the template computes the date in hidden columns (`DataCalc`) and shows it in «Data effettiva» (`=IF(E<>"",E,AG)`).
  A date typed in «Data» over a computed event wins, and «Controllo calcolo» says «Diversa dal calcolo: GG/MM/AAAA».
  The template's engine: days or months, forward or back, the summer suspension when both the rule and the
  proceeding say «Sì», then `WORKDAY` over Saturdays, Sundays and the sheet Festività.
- **The filled workbook has the same headers** as the template on every input and support sheet, and one sheet more of
  its own («Log piattaforma»), which the app leaves alone.

### What the template holds, checked cell by cell (§6.3)

No client, counterparty, lawyer, judge, PEC or e-mail address; the people are «Persona 1…3»; the properties name
`openpyxl` and LibreOffice, no person. Three things are the firm's all the same:

1. **the list of courts** in Liste («Competenza»): the offices where the firm has had cases;
2. **the shape of the filled file**: validation ranges broken where rows of the real file were (`B3:B99 B101:B154…`),
   panes frozen at row 271 and 273, a column «Riga vecchio foglio» from a migration;
3. **the firm's own work**: the Leggimi, the rules' notes, the formulas. Not personal, but the firm's.

So the template as it is never enters this public repository (§7, question 1).

## 1. Recognising the format

One reader for both formats. A workbook is in **the firm's format** when it has sheets named Pratiche, Procedimenti and
Eventi whose header row 2 holds «Codice», «Pratica», «ID» and «Atto / evento»; in **LexCraft's format** when its
sheet Pratiche has «Codice» in row 1. By the headers, never by the file name. A workbook that is both or neither is
refused with «Il file non è né nel formato di LexCraft né in quello dello scadenzario dello studio».

- **The format is a second layout**, `excel/firmLayout.ts`, declared like `layout.ts`: per sheet its name, header
  row, columns (key, header, type, input or computed), labels. Columns are found by header text (`findColumns`), so the
  firm may move or add columns as it can today with LexCraft's layout.
- **The page's «Importa» on Pratiche** takes both: a dossier's JSON (as today) and a workbook, in either format. The
  owner found the button confusing: it says what it takes, «Importa (JSON di un dossier o foglio Excel)», and the
  preview names the format it recognised: «Scadenzario dello studio (v3)».

## 2. The map, field by field

`→` is the import, `←` the export. «Kept as text» means the cell's text goes, prefixed, into the row's notes; I propose
it only where adding a field gives the lawyer nothing he would act on.

### 2.1 Pratiche (header row 2)

| Firm's column | App field | Transformation |
| --- | --- | --- |
| Codice | `code` | as is |
| Cliente | parties, role `client` | §3. ← the practice's clients, joined by «; » |
| Controparte | parties, role `counterparty` | §3 |
| Avvocato di controparte | parties, role `counterparty_lawyer` | §3 |
| PEC avvocato controparte | the lawyer's subject, `pec` | §3; never in notes |
| Responsabile, Collaboratore | `responsibleMemberId`, `collaboratorMemberId` | a member by name, §4 |
| Stato | `status` | same five labels |
| Esito, Note | `outcome`, `notes` | as is |
| Preventivo, Importo preventivo | — | **formulas** in the template (the last quote of «Preventivi e parcelle»): never read as input, never written. ← nothing; the quote travels as a row of §2.5 |
| Procedura concorsuale | `insolvencyProcedure` | **formula** in the template (from «Fallimenti e passivo»). → true when the practice has a row there; ← nothing |
| Prossimo evento … ParcelleDaInc | — | formulas: neither read nor written |

### 2.2 Procedimenti (header row 2)

| Firm's column | App field | Transformation |
| --- | --- | --- |
| Codice, Pratica | `code`, `practiceId` | as is |
| Tipo, Rito, Grado, Ruolo del cliente | `type`, `rite`, `degree`, `clientRole` | as is; values of the lists (§2.8) |
| Oggetto, Sezione, Esito, Note | `subject`, `section`, `outcome`, `notes` | as is |
| Competenza | `court` | as is |
| Giudice | party role `judge` **on the proceeding** | §3 |
| RG, N. provvedimento | `docketNumber`, `decisionNumber` | as is, as text («1234/2026» must not become a number or a date) |
| Valore | `valueCents` | euro ↔ cents (`euroToCents`) |
| Indeterminabile | `valueIndeterminable` | «Sì»/«No» |
| Spese liquidate | `costsAwardedCents` | euro ↔ cents |
| Incassate | `costsCollectedCents` | the firm says yes or no, the app an amount. → «Sì»: collected = awarded; «No» or empty: none. ← «Sì» when collected ≥ awarded > 0, «No» otherwise. A partial amount cannot be said in the cell: the export lists those proceedings in its report |
| Stato | `status` | «Aperto»/«Chiuso» |
| Sospensione feriale | `summerSuspension` | «Sì» ↔ `yes`, «No» ↔ `no`, empty ↔ null |
| Descrizione, Num, Incassato, Da incassare, KScheda, Ambito, FallManca, Stato effettivo | — | formulas. The app computes the area from the type's list item, as the template does from Liste |

### 2.3 Eventi (header row 2)

| Firm's column | App field | Transformation |
| --- | --- | --- |
| ID | `code` | as is |
| Procedimento | `proceedingId` | by code |
| Tipo | `type` | Udienza, Scadenza, Monitoraggio |
| Atto / evento | `title` | as is; empty → refused row («manca il titolo»), as today |
| Data | `date`, or `manualOverride` | **the computed date rule, below** |
| Ora | `time` | time serial ↔ `HH:MM` |
| Modalità | `mode` | «In presenza» ↔ `in_person`; «Cartolare (art. 127-ter)» ↔ `written`; «Da remoto (art. 127-bis)» ↔ `remote`. → also the short forms; ← the template's long labels, which its validation lists |
| Perentorio, Da verificare | `peremptory`, `toVerify` | «Sì»/«No» |
| Calcolato da (ID evento), Regola | `originEventId`, `ruleCode` | by code |
| Responsabile | `responsibleMemberId` | a member by name, §4 |
| Preavviso (gg) | `noticeDays` | integer |
| Stato | `status` | same eight labels |
| Data ricevuta / deposito, Ricontrolla il | `doneDate`, `recheckOn` | days |
| Esito udienza, Note | `hearingOutcome`, `notes` | as is |
| Canale (deposito o PEC) | `channel` | «Deposito telematico» ↔ `telematic`; «PEC (notifica o invio)» ↔ `pec`; «Notifica UNEP», «Altro»: **new values** `unep`, `other` (§5) |
| Ricevute complete | `receiptsComplete` | «Sì»/«No»; «Anomalia»: **new** (§5) |
| Ricevute archiviate, Archiviate il | `receiptsArchived`, `receiptsArchivedOn` | |
| Importo atteso (€), Importo pagato (€) | `expectedAmountCents`, `paidAmountCents` | euro ↔ cents |
| — | `receivedAtTime` (PEC received at) | no column. ← nothing: where the app moved a computed date for a PEC received after 21:00, the date cross-check below writes the app's date; → nothing |
| Allarme … KAttiVista | — | formulas |

**Computed dates, both ways.**

- ← An event computed in the app (`originEventId` and `ruleCode`) is written with **«Data» empty**, and its origin and
  rule, so the template computes it. With `manualOverride`, «Data» gets that day.
- ← The two engines differ: the app knows the Saturday of a civil term, the postponement a rule follows, the PEC
  received after 21:00; the template does not. The export computes, for each computed event, what the template would
  give (its algorithm, reimplemented and tested against the template's own «Prova un calcolo» cases) and, where that
  differs from the app's date, **writes the app's date in «Data»**. The template then shows the app's date and its
  «Controllo calcolo» says «Diversa dal calcolo», which is true and is what the lawyer must see. The export's report
  lists those events.
- → An event with origin and rule and empty «Data» is computed. With a day in «Data»: if that day is the app's own
  computed date for it, it is **not** an override (it is what the export wrote); otherwise it is `manualOverride`.
- → A computed column's cached value («Data effettiva», «Controllo calcolo») is never input: read only for the
  preview's cross-check, as §5.2 of the Work spec says.

### 2.4 Diario (header row 2)

| Firm's column | App field | Transformation |
| --- | --- | --- |
| Data | `date` | day |
| Pratica | `practiceId` | by code |
| Autore | `authorMemberId` | a member by name, §4. A name that is no person («Migrazione», «Fusione dei file») is a source, not an author: the row arrives without author and the name stays at the start of the text |
| Testo | `text` | as is |
| Riga vecchio foglio | — | a migration's leftover: neither read nor written |
| — | `kind` | no column. ← an entry that is not a note gets its kind at the start of the text («[Esito] …»); → `note`, or the kind when the text starts with one of those marks |

The diary has no code: an entry is the same when practice, date, author and text are (as LexCraft's import does).

### 2.5 Preventivi e parcelle → Contabilità

| Firm's column | App field | Transformation |
| --- | --- | --- |
| Codice (PP-001) | the document's `number` | the app numbers its documents by practice (P-001/3). → kept as the document's number when the firm's code is free, so that a second import finds the same document; ← the app's number |
| Pratica, Procedimento | `practiceId`, and the proceeding | the app's fee document has no proceeding today: §5 |
| Tipo | the document's kind | **«Parcella»** is a fee note: a `proforma`, which becomes `invoice` when «N. fattura» is written. **«Preventivo»**: the app has no quote document, only the practice's quote status and amount: §5 and question 2 |
| Data | `issuedOn` | day |
| Descrizione | `reason` | as is |
| Importo totale (€) | `amountCents` (the total the lawyer wrote) | euro ↔ cents. The template does no tax: the amount is the total, as the app's document issued before the lines (spec 2026-12-13 §3.5) |
| Stato | `status` and collections | Parcella: «Da emettere» ↔ draft; «Emessa» ↔ issued; «Pagata in parte», «Pagata» ↔ issued with collections; «Annullata» ↔ **new** cancelled state (§5). Preventivo: «Da fare», «Inviato», «Accettato», «Rifiutato» (question 2) |
| N. fattura | `invoiceNumber` | as is |
| Entro il | due date | **new** field `dueOn` (§5); the template uses it for «PARCELLA DA INCASSARE» |
| Incassato (€), Data incasso | a `WorkCollection` | → one collection of that amount on that day; ← the sum of the document's collections and the date of the last. Several collections become one in the file: the export says so in its report |
| Responsabile | member | §4 |
| Note | `notes` | as is |
| Cliente / controparte … Num | — | formulas |

The recipient (`recipientSubjectId`) is the practice's first client, as the app proposes when a document is drawn.

### 2.6 Fallimenti e passivo → insolvency data

One row per insolvency proceeding (a proceeding of type «Concorsuale»). Grey columns are formulas reading Procedimenti
and Eventi: neither read nor written.

| Firm's column | App field | Transformation |
| --- | --- | --- |
| Procedimento | the proceeding | by code |
| Debitore | party role `counterparty` on the proceeding | §3. In an insolvency the debtor is the other side |
| Curatore, PEC curatore | party role `trustee` (**new role**, «Curatore», side `neutral`), PEC on the subject | §3 |
| Tipo di procedura | `insolvency.procedureType` | **new**, free text from a list (fallimento, liquidazione giudiziale, concordato…) |
| Rango | `insolvency.rank` | **new**, text («privilegiato art. 2751-bis n. 2») |
| Stato della domanda | `insolvency.claimStatus` | **new**, the template's eight states |
| Responsabile | — | the proceeding has no responsible of its own: → the practice's, if empty; a different name is reported |
| Note | `insolvency.notes` | **new** |
| Credito insinuato, Termine domanda, Udienza di verifica, Esito, Riparti, Prossima scadenza… | — | formulas: the credit is the proceeding's «Valore», the dates are events, the outcome is the proceeding's |

### 2.7 Regole, Festività

| Firm's column | App field | Transformation |
| --- | --- | --- |
| Codice, Descrizione, Riferimento, Note | `code`, `description`, `reference`, `notes` | as is |
| Direzione | `direction` | «avanti»/«indietro» (lower case in the template) |
| Quantità, Unità | `quantity`, `unit` | «giorni», «mesi». ← a rule in years is written in months (×12), which the template computes the same way |
| Sospensione feriale | `summerSuspension` | «Sì»/«No» |
| Se cade di festivo | `holidayPolicy` | «Proroga al primo giorno non festivo (art. 155 c.p.c.)» ↔ `extend`; «Anticipa al giorno non festivo precedente» ↔ `anticipate` |
| Validata | — | → never: an import never validates a rule (Work spec §5.10). ← «Sì» when validated in the app |
| — | `saturdayIsHoliday`, `followsPostponement` | no column: → a rule of the file keeps the app's values (the catalogue's when it is the catalogue's code); ← the difference shows in «Controllo calcolo» (§2.3) |
| «Prova un calcolo» (L–M) | — | the template's own tester: left alone |
| Festività: Data, Festività | holidays with no court | a holiday of one court only has no place in the template: ← left out and reported; → national |

### 2.8 Liste

| Firm's list | App | Both ways |
| --- | --- | --- |
| Persone | the firm's members | ← the live members' names, which the template's people validations read; → §4 |
| Competenza | list `courts` | |
| Tipo procedimento + Ambito del tipo (O) | list `proceeding_types`, its area in `extra` | Giudiziale, Stragiudiziale, Esecuzioni, Fallimenti ↔ the app's four areas |
| Rito, Ruolo del cliente | lists `rites`, `client_roles` | |
| Grado | — | the app has no list of degrees: ← the template's own plus the degrees the data use; → nothing |
| Modalità udienza, Tipo evento, Stato evento, Stati che chiudono, Stato pratica, Sì/No, Preventivo, Stato procedimento, Ambito, Mesi, Stato preventivo o parcella, Tipo documento, Mese (menu), Anni | the template's machinery | left as the template has them |

A list holds rows 2 to 40: 39 values. A longer one in the app is cut to 39 in the file, and the export says which.

## 3. The parties

The firm's format has one cell per role; the app has the address book (`WorkSubject`) and parties (`WorkParty`), as
spec 2026-12-03 made them. The import does what that spec's one-time step `subjects_from_names` did, with the same rules,
so a firm migrated once and a firm imported later end with the same address book.

**One cell, several names.** ← a practice's clients are joined by «; » in their order; the PECs of the counterparty's
lawyers in the same order. → a cell is split on «;» only (never on «e», «,» or «/», which are in company names), and the
n-th PEC goes to the n-th lawyer.

**The same subject in two rows. Proposal: by name, the PEC deciding between lawyers.**

1. A name is compared as the address book's `searchName`: lower case, no accents, the titles «Avv.», «Dott.» … set aside.
2. A name equal to **one** subject of the address book is that subject. Equal to **several**: the preview asks which, or
   a new one; it never guesses.
3. A name equal in several rows of the file is one subject.
4. **A lawyer is also told by the PEC.** Same name and another PEC is another subject (spec 2026-12-03 §4); same name,
   no PEC, is the first one.
5. A PEC alone, with no lawyer's name, is a subject named after the address, for the lawyer to rename.
6. The kind is `organisation` when the name ends in a company form (S.r.l., S.p.A., …), else `person`.

The tax code would be the best key, but the firm's format has no column for it; the address book's duplicates (spec
2026-12-03 §2.5) then propose what the name alone could not tell.

**Re-import.** A practice that already has a party of that role and subject is unchanged. A name in the file that the
practice does not have is added; a party the file no longer names **is not removed** (nothing that deletes is automatic,
Work spec §5.6): the preview lists it as «nell'app ma non nel file».

← The export writes each subject's name as the address book has it, and the lawyer's `pec`.

## 4. The firm's people

Today an unknown name refuses the row. In the firm's format the people are the firm's own spelling, so:

- **The preview lists every name that is no member**, with how many rows use it, and offers per name: **«Crea
  persona»** (one click, an active collaborator), **«È …»** (an existing member, which then gets that spelling as its
  short name), or **«Lascia vuoto»** (the rows arrive without that person). The import does not run while a name has no
  choice.
- **Names it never proposes to create**, shown apart with the reason, and never guessed:
  - a **composite name**: «&», «+», «/», « e » between two capitalised words («Rossi & Bianchi»). The lawyer
    chooses one member, or leaves it empty;
  - a **name that is also a party's**: equal to a client's, counterparty's or other subject's search name in the file or
    in the address book, or to one word of such a name («Mario» when «Mario Rossi» is a client). «Questo nome compare
    anche come cliente»: the lawyer decides.
- A member created here is in the change log with source `import`, like everything else of the import.

## 5. What the app gains, and what it keeps as text

I propose to **add to the model** whatever the lawyer acts on or the template's alarms read, and to keep nothing as
text but the diary's kind. One local migration (reserved in the register, asked of Alfred before it is written):

| Addition | Why |
| --- | --- |
| `WorkEvent.channel`: `unep`, `other` | the template's «Notifica UNEP» and «Altro»; its PEC receipts alarm skips them |
| `WorkEvent.receiptsAnomaly` (boolean) | «Ricevute complete» = «Anomalia» raises «ANOMALIA NEL DEPOSITO» |
| `WorkFeeDocument.proceedingId` (optional) | a fee note of one proceeding |
| `WorkFeeDocument.dueOn` | «Entro il», which raises «PARCELLA DA INCASSARE» |
| `WorkFeeDocument.status` `cancelled` | «Annullata»; today a document is only draft or issued |
| quotes: question 2 | |
| party role `trustee` («Curatore») | the curator of an insolvency, with his PEC |
| `WorkInsolvency` (one per proceeding: `procedureType`, `rank`, `claimStatus`, `notes`) | the four columns of «Fallimenti e passivo» the template does not compute |

Kept as text, prefixed: only the diary entry's kind (§2.4). Left out: «Riga vecchio foglio», the template's tester, its
machinery lists. Each addition is the app's from then on: the practice's page shows it, not only the export.

## 6. The export into the template

### 6.1 The engine: edit the template in place

Three ways were weighed:

1. **`xlsx.ts`, the app's writer**, writes a workbook from scratch: it cannot carry 60,000 formulas, 22 sheets,
   conditional formats and validations it does not model. No.
2. **A workbook library that loads and saves** (ExcelJS, SheetJS): it keeps only what it models; conditional formats,
   validations or protections it does not know are dropped. Work spec §5.3 already refuses it for a firm's file.
3. **Edit the archive in place**: open the `.xlsx` with the reader the app has (`read.ts`: fflate, saxes, the limits
   of §5.2), rewrite only the XML of the input and support sheets, and in those only the input cells; copy every other
   part byte for byte. **This one.** It is the engine Work spec §5.3 describes for the linked workbook, which is not
   built yet: built here, the linked workbook reuses it.

How it writes:

- a cell keeps its style (`s`), so the template's date, euro and time formats apply; text is an inline string
  (`t="inlineStr"`), never a formula, with `quotePrefix` when it starts like one (as `xlsx.ts`);
- a cell that holds a formula is never written; a test fails if a plan names one;
- rows are filled from the first data row, in code order; a row of the template's range left over is emptied of input
  values, never deleted;
- formulas' cached values are dropped and the workbook is set to recalculate on open (`fullCalcOnLoad`), so the views
  are right when Excel or LibreOffice opens it;
- protections, validations, conditional formats, hidden sheets and the sheets the app does not know («Log
  piattaforma», «Leggimi») are bytes copied;
- the file is written where the shell's dialog chose, atomically (`file.ts`), and the template file is never written.

**Proven by tests**, on a synthetic template built in the test with the same structure (formulas, validations,
protection, a hidden sheet): every part not touched is byte-identical; no formula changed but the range ends of §6.4; a round trip
export → import gives the same register. **By hand once**, in the first task: the exported file opens in Excel and
LibreOffice without repair, the views fill, «Controllo calcolo» is empty where the engines agree.

### 6.2 Which template, and how many rows

- **The firm's own template**, chosen in the shell's dialog when the lawyer exports for the first time (as a linked
  workbook is) and remembered (answer 1). The app checks its headers (§1) before writing anything.
- **A sheet that is too short is lengthened** (§6.4), never cut and never refused for its size alone.

### 6.3 What may enter the repository

No template: not the firm's (§ «as measured», three reasons), and none generated from it (answer 1). The tests build
their synthetic templates in code, with «[PROVA]» rows and invented lists.

### 6.4 Lengthening the template (the owner's answer 3)

When a sheet's data need more rows than its range has, the export lengthens that sheet first, in memory, then fills it.
The file is written only when both are done: a lengthening that stops leaves nothing written.

**How long.** The new range holds the data and at least 20% more prepared empty rows, rounded up to the next hundred:
1,240 events give a range of 1,500 rows (1,240 × 1.2 = 1,488). A sheet that already has that margin is not touched.
A sheet whose data fit but leave less than 20% free is lengthened too, so the lawyer can keep writing in Excel.

**What moves, for a sheet `S` whose last prepared row goes from `L` to `L'`:**

1. **The rows.** Rows `L+1 … L'` are copies of row `L`: each cell's style, and its formula as Excel's fill-down gives it
   (a relative row reference moves by the row's distance, an absolute one stays). Input cells stay empty. Row
   attributes (height, hidden, style) are copied.
2. **The ranges over `S`'s rows**, in every formula of every sheet, the blue views' included: a reference to `S` whose
   rows start at `S`'s first data row and end at `L` (`Eventi!$AH$3:$AH$1002`, `$A$3:$A$1002` inside `S`) ends at
   `L'`. A running range anchored at the first row (`$AH$3:$AH3`) is a relative reference and moves with step 1.
3. **Defined names** (and the print areas, which are defined names) whose range over `S` ends at `L`.
4. **Data validations** of `S`: each piece of an `sqref` that ends at `L` ends at `L'`, and so does a list source
   that is such a range. A broken `sqref` (`B3:B99 B101:B154 …`) keeps its pieces; only the last grows.
5. **Conditional formats** of `S`: their `sqref` as above; their formulas as in 2.
6. **The autofilter** of `S`, and the sheet's `dimension`.
7. **Frozen panes** are a view, not a range: they stay where the template has them; one that would fall below `L'`
   cannot, since `L'` only grows.

**What stops it.** Lengthening is safe only where every reference is understood. The export reads every formula of the
workbook with a tokenizer (strings, quoted sheet names, A1 references and ranges, whole columns, functions) and stops,
naming the sheet, the cell and the reference, when it finds:

- a reference into `S`'s data rows that is neither a same-row reference, nor a range from the first data row to `L`,
  nor a single absolute cell above the data (a header, a yellow cell);
- a reference to a row of `S` after `L`, which would be overwritten;
- a shared formula (`t="shared"`) or an array formula over `S`'s rows, a table (`tableParts`), an R1C1 or structured
  reference, an external workbook, `INDIRECT` or `OFFSET` over `S`: forms whose reach cannot be read from the text.

Message: «Il modello non si può allungare con certezza: Settimana!C5 legge Eventi!$A$3:$A$800, che non arriva all'ultima
riga (1002)». No file is written.

**The views have rows of their own.** A blue view lists at most its own rows (300 in «Scadenzario atti», 150 in
«Settimana»). Those are not data ranges: they are not lengthened. When the open events are more than a view can show,
the export's report says so, by view and count.

**Proof.** Two kinds of test:

- **Automated**, on a synthetic template built in the test with the same shapes: rows pre-built with formulas, ranges
  read from other sheets, a running range, broken validation `sqref`s, conditional formats, an autofilter, frozen panes
  low in the sheet, a hidden support sheet. Lengthened from 100 to 300 rows: every formula is compared with the one
  expected; each «stop» case above has its test and leaves no file.
- **Once, by hand, outside the repository**, on the firm's empty template: lengthened from 1,000 to 3,000 event rows,
  one «[PROVA]» event written on row 2,999, recalculated by LibreOffice without a window (`soffice --headless`), and the
  views checked to show it (Scadenzario atti, Settimana, Quadro completo, Scheda pratica). The result is noted in the
  pull request by counts only; the file stays in a scratch folder and is deleted.

## 7. The import

As LexCraft's import today (Work spec §5.10, `import.ts`), with the firm's layout:

- **The preview writes nothing**: plan, then a dry run in a transaction rolled back. It lists rows created, updated,
  unchanged, in conflict, invalid; the new subjects and the matches it made; the names of §4 waiting for a choice; the
  accounting documents and collections; the dates that would move.
- **The import is one transaction**, through the services, every change log row with source `import`. A refusal
  anywhere rolls back everything. The state is compared with the preview's; a change in between is a 409.
- **Nothing is deleted**; a rule never arrives validated.
- **Nothing of the file in the logs.** The routes log counts and outcomes (`recordExcel`), never a cell, a name, a code
  of a practice or a path; an error's text is fixed Italian, never the file's. The held preview lives in memory for
  fifteen minutes and is dropped on apply.
- **No ceiling on the writes** (the owner's own register is 3,005, past the cap of 3,000 the import had): the apply is still ONE
  transaction, all or nothing, whose time limit grows with the plan (30 s and 15 ms a write, at most ten minutes); `MAX_OPS` (50,000)
  is a bound against abuse only. The preview says, per sheet, why rows are refused (`refusedBy`, over all of them), and offers a
  default for each name (`suggested`).
- **Limits** are the reader's (§5.2): 20 MB, 2,000 entries, 200 MB inflated, no DTD. The firm's template is 1.8 MB
  with 22 sheets, under `MAX_SHEETS` (32).
- **The real file is the owner's test**: every automated test uses synthetic «[PROVA]» rows in a synthetic template.

## 8. Risks

- **The two engines disagree** on some dates (§2.3). Mitigated by writing the app's date and letting «Controllo
  calcolo» say so; the export's report lists them.
- **A template from another version** of the firm's file moves or renames columns. Columns are found by header; a
  missing required one refuses the file with its name.
- **The filled file is personal and judicial data.** The export writes only where the dialog says; nothing is copied
  elsewhere, cached or logged. A path in a request is refused (Work spec §5.8).
- **A round trip loses** what the template cannot say: partial collections of costs, several collections of one fee
  note, court holidays, more than 39 values of a list. Each is in the export's report, by count and code, never hidden.

## 9. Pull requests

After the owner's answers. Core first, then web; each with tests on «[PROVA]» data and an independent review.

1. Core: the migration of §5 and the services that use it (reserved first).
2. Core: `firmLayout.ts`, format recognition, the in-place writer with its round-trip tests, and the lengthening of §6.4.
3. Core: the import (parties, people, accounting, insolvency) and its preview.
4. Core: the export, its date cross-check and report.
5. Web: «Importa» that takes both formats, the preview with the names of §4, «Esporta nel formato dello studio».

## Questions for the owner

1. **Il modello nell'app.** Esportare in quale modello?
   - (a) **Quello dello studio**, scelto una volta con la finestra del Mac (proposta): nel repository pubblico non entra
     niente dello studio, e segue le versioni future del file.
   - (b) Un modello pulito generato da noi e incluso nell'app (§6.3): funziona per chiunque, ma pubblica in MPL formule,
     regole e Leggimi dello studio, che sono lavoro dello studio.
   - (c) Tutti e due.
2. **I preventivi.** L'app oggi ha un solo preventivo per pratica (stato e importo); il foglio ne ha quanti se ne vuole,
   con «Rifiutato».
   - (a) **Un documento «Preventivo» nella Contabilità** (proposta), accanto a proforma e fattura, con i suoi stati; lo
     stato e l'importo della pratica diventano quelli dell'ultimo, come fa il foglio.
   - (b) Solo l'ultimo preventivo, nei campi della pratica; gli altri nel diario.
3. **I fogli pieni.** Risposta cambiata da Guglielmo: niente tetto, l'esportazione allunga il modello (§6.4).
4. **Le aggiunte al modello (§5)**: canale UNEP e Altro, anomalia delle ricevute, parcella per procedimento con «Entro
   il» e «Annullata», ruolo «Curatore», dati della procedura concorsuale. **Tutte** (proposta), o qualcuna resta
   testo nelle note?
5. **Le parti nella stessa cella.** Più clienti in una cella separati da «;» (proposta). Va bene, o lo studio scrive in
   un altro modo (una riga per cliente, «e», virgola)?
