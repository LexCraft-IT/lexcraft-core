# Work: «Contabilità», one place for time, fees, advances and collections (T169)

Status: decided, 13 December 2026 (the owner's answers C1…C6, below; C7 on 14 December, G-798). It extends `2026-12-07-work-time-fees-design.md` («B3» below), which stays the
contract for entries, rates, fee documents and collections; this design changes what B3 left out on purpose, and only
where the owner's answers of 13 December say so (C1…C6 below). Local mode only, as B3: every table and route is the
desktop app's, and nothing here reaches LexCraft's servers (G-621, G-644).

The decisions it rests on:

- The owner, 13 December: «dobbiamo assolutamente unificare tutte quelle finestre per orari, fatture etc... in una
  finestra contabilità».
- The memo of 12 December, points 18-20: «Ore da fatturare» and «Compensi» become one section, «Contabilità»; the
  billable event (an hour is one case of it), billing by the hour optional and switchable off, by practice, by act or
  by the hour; debts and collections stay, an advance is recorded and the parcella prepared.
- G-762, step 3: the specification first, then the building.
- The acceptance test of 13 December, section «Contabilità»: K1 (no general expenses, fund contribution, VAT or
  withholding: **blocks** if a document is issued), K2 (an advance is subtracted from nothing), K3 (an expense has no
  kind), K4 (four screens with the same six figures, two names for one state), K5 (no way to the rate from «Nessuna
  tariffa»).
- **G-687** (7 December) put VAT, the fund contribution and withholding outside B3. K1 asked for them, and the owner
  reopened it on 13 December (C1): they are computed and shown on every document. The electronic invoice (SdI, fiscal
  number) stays the lawyer's invoicing program's, and the forensic parameters stay as B3 §12 says.

## The owner's answers (13 December)

| | Question | Answer |
| --- | --- | --- |
| C1 | VAT, CPA, general expenses and withholding on a document (reopens G-687) | A breakdown with every line, computed and shown; the document stays a record (a proforma or the record of an invoice). The electronic invoice (SdI, fiscal number) stays the lawyer's invoicing program's |
| C2 | The tax regime | One setting of the firm, ordinary or flat-rate («forfettario»), changeable |
| C3 | When withholding applies | **Chosen on each document** («La scelgo su ogni documento»): a switch on the document, nothing on the address book's subject |
| C4 | The billable event | Three kinds of entry: time, expense, and a fixed fee (for an act, a phase, or the practice as a whole). Each practice says how it is billed: by the hour, flat, by act. «Registro le ore: no» in the settings hides time everywhere |
| C5 | Advances | An advance prepares a document of its own (a «parcella d'acconto») with the same lines; the final one deducts what the advances already asked, and shows the client's balance |
| C6 | The window | One «Contabilità» entry in the bar instead of Ore, Da fatturare and Compensi, with four tabs; one «Contabilità» tab in the practice instead of «Tempo e spese» and «Addebiti e incassi» |
| C7 | The withholding's base | **Fee + general expenses + taxable expenses, without CPA, VAT and the art. 15 advances** (14 December, G-798: «Compenso + spese generali + spese imponibili, esclusi CPA, IVA e spese anticipate (art. 15) (consigliata)»), §3.3 |

Every answer but C3 is the one recommended; C3 is §3.2.

## Risks first

- **A wrong figure sent to a client.** K1 is a block because a proforma that says 920 € where the client owes 920 €
  plus general expenses, CPA and VAT, less withholding, is a wrong request for money. Every rate and every rule of §3
  cites its source; none is LexCraft's own. Where the law leaves a choice («di regola» 15%), the figure is a default the
  lawyer changes.
- **One engine, the same figure as mcp-legal-it.** `fattura_avvocato` and `nota_spese` of `vendor/mcp-legal-it`
  (`src/tools/fatturazione_avvocati.py`) already compute these lines, each rounded to the cent half up (art. 5 Reg. CE
  1103/97). The app's engine (§3.4) is TypeScript in the core, reproduces their figures to the cent on shared cases, and
  says where it differs on purpose (§3.3, the withholding's base).
- **A rate that changes after the fact.** VAT or CPA may change by law. An issued document keeps the rates and lines it
  was issued with (written on it, as B3 writes the applied hourly rate); a draft follows the firm's settings as they are.
- **This is not an invoice.** LexCraft issues no electronic invoice and gives no fiscal number (B3 §4.4 stays). The
  page says so on every document: «Prospetto: la fattura elettronica la emette il tuo programma di fatturazione».
- **Client data.** Every new amount and percentage, on a document or in the firm's settings, is `personal; mirror:
  confirm`, as B3's amounts (for a lawyer alone, the flat-rate regime says what he earns); the flags (`withholding`,
  `stamp`, `advance`, `billingMode`, `timeTracking`, `expenseKind`) are `non-personal; yes`.

## 1. The window «Contabilità» (C6, K4, K5)

### 1.1 In the bar

One entry, «Contabilità» (`/work/contabilita`), replaces «Ore», «Da fatturare» and «Compensi». The three old addresses
redirect to its tabs (`/work/ore` → `?scheda=voci`, `/work/da-fatturare` → `?scheda=da-fatturare`,
`/work/compensi` → `?scheda=riepilogo`), as the other moved addresses do (`MovedTo`).

| Tab | What it shows | Reads |
| --- | --- | --- |
| **Riepilogo** (default) | The six figures, once, for the scope; below, the months (issued and collected) and the clients' balances (§4) | `GET /views/fees`, `GET /views/balances` (§4) |
| **Da fatturare** | One row per practice with something to bill, with «Prepara il proforma» on each row | `GET /views/to-bill` |
| **Voci** | The hours by day (the bar chart of today's «Ore»), and under it the entries of the period; a day clicked narrows the list to that day | `GET /views/hours`, `GET /entries?from&to&scope` |
| **Parcelle e incassi** | Every document and every collection of the scope, filtered by state | `GET /fee-documents`, `GET /collections` |

The scope («Tutto lo studio» / «Le mie pratiche») sits once, above the tabs, and holds for all four, as B3 §7 reads
it: on documents, collections and totals the practices the session's member works on; on entries and hours, the
entries that are the session's member's.

### 1.2 In a practice

One tab «Contabilità» replaces «Tempo e spese» and «Addebiti e incassi», in this order: the practice's figures (once),
how it is billed and its rate (with «Scrivi la tariffa» opening the practice's edit at the field: K5), the entries with
«Registra un tempo», «Aggiungi una spesa», «Aggiungi un compenso» (§2), then documents, then collections.

### 1.3 One name for one state

An entry's `billing` keeps B3's four values; the page names them once: «Da fatturare», «In bozza», «Fatturato», «Non
fatturabile». «Anticipata» goes: whether the firm paid an expense is said by the expense's kind (§2.2), not by its
billing state.

## 2. The billable event (C4, K3)

### 2.1 A third kind of entry: the fixed fee

`WorkEntry.kind` gains `fee`: a fixed amount for a piece of work, written by the lawyer, with its description («Atto di
citazione», «Fase di studio», «Forfait per la pratica»). It has `amountCents` (more than zero), no minutes, no rate. It
may name an event (`eventId`: the hearing, the filing) as time does. It is `billable` and follows B3's billing states.

What it is worth is its amount. In the totals (B3 §6) a fee counts with time, as the lawyer's compenso: `timeCents`
becomes «what the work is worth», time and fees. A new field `feesCents` says the fees' part.

### 2.2 The kind of an expense (K3)

`WorkEntry.expenseKind`, an expense's only:

| Value | On the screens | Treatment on a document (§3) | Source |
| --- | --- | --- | --- |
| `exempt` | «Anticipata per conto del cliente (esclusa da IVA)» — contributo unificato, marca, notifica, diritti | Outside VAT, CPA and withholding; documented | art. 15 co. 1 n. 3 d.P.R. 633/1972 |
| `taxable` | «Spesa imponibile» — travel, copies, costs of the firm recharged | With the compenso: VAT, CPA and withholding apply | art. 13 d.P.R. 633/1972 (the base includes the costs recharged); art. 11 l. 576/1980 (CPA on every fee in the VAT turnover) |

Default `exempt`, which is what the expenses of a lawsuit are; the form always asks it (K3), the route takes `exempt` when it is left out, and old rows read
`exempt`.

### 2.3 How a practice is billed

`WorkPractice.billingMode`: `hourly` | `flat` | `per_act`, default the firm's (§3.1). It decides what the practice's tab
offers first («Registra un tempo» or «Aggiungi un compenso») and nothing else: every kind of entry is always accepted.

### 2.4 Hours switched off

`WorkOrganisation.timeTracking`: boolean, default true. False: the bar's «Voci» shows no hours chart, the practice's tab
offers no «Registra un tempo», the totals show no minutes. Entries already recorded stay and still count.

## 3. A document's lines (C1, C2, C3, K1)

### 3.1 The firm's settings

On `WorkOrganisation`, edited in «Impostazioni › Studio»:

| Field | Default | Source of the default |
| --- | --- | --- |
| `taxRegime`: `ordinary` \| `flat_rate` | `ordinary` | — (C2) |
| `generalExpensesBp` (basis points) | 1500 (15%) | art. 2 co. 2 D.M. 55/2014: «di regola nella misura del 15 per cento del compenso totale» |
| `cpaBp` | 400 (4%) | art. 11 l. 576/1980; Cassa Forense regulation (4%) |
| `vatBp` | 2200 (22%) | art. 16 co. 1 d.P.R. 633/1972 |
| `withholdingBp` | 2000 (20%) | art. 25 co. 1 d.P.R. 600/1973 |
| `billingMode` | `hourly` | — (C4) |
| `timeTracking` | true | — (C4) |

### 3.2 Withholding: a switch on each document (C3)

`WorkFeeDocument.withholding`: boolean, `non-personal; yes`, default false. The draft shows it as a switch beside the
recipient, «Il cliente trattiene la ritenuta d'acconto (sostituto d'imposta)», and the lines follow it at once. Nothing
is stored on the subject and nothing is guessed from it: the lawyer chooses on each document. In the flat-rate regime
the switch is not shown (no withholding, l. 190/2014 art. 1 co. 67). An issued document keeps what it was issued with.

### 3.3 The lines, in order

With `C` the compenso (the time's value, the fees and, on a document with its own amount, that amount instead), `T`
the taxable expenses and `E` the exempt ones:

| Line | Ordinary regime | Flat-rate regime | Source |
| --- | --- | --- | --- |
| Compenso | `C` | `C` | |
| Spese generali | `C × generalExpenses` | same | art. 2 co. 2 D.M. 55/2014 |
| Spese imponibili | `T` | `T` | art. 13 d.P.R. 633/1972 |
| CPA | `(C + SG + T) × cpa` | same | art. 11 l. 576/1980 |
| Imponibile IVA | `C + SG + T + CPA` | — | art. 13 d.P.R. 633/1972 |
| IVA | `imponibile × vat` | none: «Operazione senza applicazione dell'IVA, art. 1 co. 58 l. 190/2014» | art. 16 d.P.R. 633/1972; l. 190/2014 art. 1 co. 54-89 |
| Spese anticipate (art. 15) | `E` | `E` | art. 15 co. 1 n. 3 d.P.R. 633/1972 |
| Bollo | 2 € when the amount outside VAT (`E`, or everything in the flat-rate regime) passes 77,47 € | same | d.P.R. 642/1972, all. A, tariffa parte I, art. 13 |
| **Totale documento** | sum of the lines above | | |
| Ritenuta d'acconto | `−(C + SG + T) × withholding`, when `withholding` | none | art. 25 d.P.R. 600/1973; l. 190/2014 art. 1 co. 67 |
| **Netto a pagare** | total less withholding | total | |

- Each line is rounded to the cent, half up (art. 5 Reg. CE 1103/97), as mcp-legal-it does; a sum is of rounded lines.
- **The withholding's base.** mcp-legal-it's `fattura_avvocato` withholds on the compenso alone, and `nota_spese`
  computes none. Art. 25 d.P.R. 600/1973 withholds on «compensi comunque denominati»: the general expenses and the
  taxable expenses recharged are part of them, the CPA, VAT and the art. 15 advances are not. This design takes that
  base, and the owner chose it on 14 December (C7, G-798); an issue on mcp-legal-it proposes the same base.
- **The bollo** is the client's when charged on the document, as mcp-legal-it says; a document may take it off.
- Every percentage is the document's own copy of the firm's setting, editable on a draft («Spese generali 10%» for an
  agreement), written on it when it is issued and never recomputed (B3 §2.2).

### 3.4 The engine

`apps/server/src/work/taxLines.ts`: a pure function from (`C`, `T`, `E`, the percentages, regime, withholding, bollo)
to the lines, in integer cents and basis points, half up as `floor((x × bp + 5000) / 10000)`. Its tests run the cases of
§3.3 and a table of cases computed with `fattura_avvocato` and `nota_spese` (the figures that must agree to the cent),
plus the base of the withholding where it differs on purpose.

### 3.5 What a document stores

`WorkFeeDocument` gains: `generalExpensesBp`, `cpaBp`, `vatBp`, `withholdingBp` (int?, the draft's own; empty follows
the firm), `withholding` (boolean, default false, §3.2), `stamp` (boolean, default true); written when it is issued,
`taxRegime`, `linesJson` (§3.3), `totalCents`, `netCents`; and for §4 `advance`, `settledCents` and `deductionsJson`.
`amountCents` is now the fee `C` alone: the lawyer's own, or on a draft without one the value of its time and fixed fees;
the expenses are lines of their own (B3 summed them into the amount). The migration writes `total = net = amount` on the
documents issued before, which read as one amount.

The answer `FeeDocument` gains `lines: DocumentLines` (an object: `grossFeeCents`, `advancesCents`, `feeCents`,
`generalExpensesCents`, … `totalCents`, `withholdingCents`, `netCents`), `rates`, `ownRates`, `regime`, `withholding`,
`stamp`, `totalCents`, `netCents`, `advance`, `advanceSettledCents`, `advanceLeftCents` and `deductions[]`.

**An issue writes what the page showed.** The firm's settings and the advances deducted elsewhere change a draft's lines
without changing its `version`, so the issue may name the `totalCents` and `netCents` the page showed; if they moved,
409 `fee_document_changed` and the page reads them again.

### 3.6 Which totals change (B3 §6)

| Field | Before | After |
| --- | --- | --- |
| `issuedCents` | the documents' amounts | the documents' `totalCents` |
| `outstandingCents` | amount less collected | `netCents` less collected (what the client pays, net of the withholding he pays to the State) |
| `toBillCents` | value of the entries | time, fixed fees and expenses to bill, without taxes |

B3 §4.2's states `part_collected` and `collected` are measured on `netCents`; B3's missing `amount` now means that the
total is nought, unless advances cover the whole fee (§4).

## 4. Advances (C5, K2)

- «Registra un acconto» asks what the client pays, and whether he withholds, and makes an **advance document**
  (`advance: true`, a parcella with no entries): its fee is the least one whose net reaches the amount, a few cents over
  when rounding skips it; refused (400) only where the stamp duty's jump leaves no such fee. A lawyer who receives an
  advance bills it when it is paid (art. 6 co. 3 d.P.R. 633/1972: a service is made, for VAT, when it is paid). The
  server makes no collection: the page issues the document and records the collection on it.
- **Every document of the practice that is not an advance deducts**, while a draft, what is left of each issued advance,
  the oldest first, up to its own fee: a line «A dedurre: acconto …» on `C`, so that general expenses, CPA and VAT are
  not asked twice. Issued, it writes what it took (`deductionsJson`) and adds it to the advance's `settledCents`, kept on
  the proforma of an advance's pair (a proforma and its invoice are one advance); reopened, it gives back exactly that.
  An invoice that follows a proforma bills what the proforma deducted and takes nothing itself. A document whose fee the
  advances cover whole, with nothing else, is issued at nought. An advance with anything deducted is not reopened, and
  its invoice bills no less fee than was deducted: 409 `advance_settled`.
- **A fondo spese is not an advance on the fee.** Money received for the costs advanced in the client's name (art. 15)
  is not a fee and is not billed when received: it stays a collection on the practice with no document («Registra un
  fondo spese»), as B3's advance was.
- **The client's balance** (K2): `GET /views/balances` answers `{ rows: [{ subject, practices, netCents,
  collectedCents, balanceCents }], unbilledAdvancesCents }`: per recipient of the issued documents (a pair once), the
  net less what was collected; and the collections recorded with no document, money in not yet billed. What is still
  to bill is the window's «Da fatturare».

## 5. The routes and types that change

| Route | Change |
| --- | --- |
| `GET/PATCH /org` | the settings of §3.1 |
| `POST/PATCH /entries` | `kind: 'fee'`; `expenseKind` on an expense |
| `POST/PATCH /practices` | `billingMode` |
| `POST/PATCH /fee-documents` | the percentages, `withholding`, `stamp`; on creation `advance`, `advanceNetCents` |
| `POST /fee-documents/:id/issue` | `totalCents`, `netCents` (optional): the figures the page showed |
| `GET /fee-documents*` | as §3.5 |
| errors | 409 `fee_document_changed`, `advance_settled` |
| `GET /views/balances` | new (§4) |

Migrations: two (§7, PR 3 and PR 4), each additive, every new column nullable or with a default; SQLite takes a new
CHECK only by rebuilding a table, so `work_entries` and `work_practices` are rebuilt by hand. Old documents read as
issued with no taxes (their `totalCents` = `netCents` = their amount), so no figure of an issued document moves.

## 6. Tests

- The engine: every line of §3.3, both regimes, with and without withholding and bollo, the bollo's threshold (77,47 /
  77,48), the cases against mcp-legal-it to the cent.
- An issued document keeps its lines after the firm's percentages change; a draft follows them.
- An advance: its net is the amount paid, or a few cents over; a document deducts what is left of it, exactly, and gives
  it back reopened; a pair is deducted once; the balance is right.
- The old documents: their figures unchanged after the migration.
- The web: the window's four tabs, the old addresses' redirects, the practice's one tab, at 1280 and 390 px, light and
  dark (`scatti`).

## 7. Pull requests

1. **This spec** (docs).
2. **web: the window «Contabilità»** (§1): the bar, the four tabs, the redirects, the practice's single tab, K5, the
   names of §1.3. No core change: it reads B3's routes (web #161).
3. **core: the billable event** (§2): `fee`, `expenseKind`, `billingMode`, `timeTracking`; migration. Then **web** for
   it.
4. **core: the lines** (§3): the engine (#919), the firm's settings, the document's fields and its switch; migration.
   Then **web**: the breakdown on the document card, the switch, the settings.
5. **core + web: advances and balances** (§4).
