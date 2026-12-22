# Work: time, expenses and fee documents (B3), in the desktop app only

Status: contract, 7 December 2026. Tables, routes and response shapes come first, so that the web can build its
screens on fake data with the same shapes (`fakeWorkApi`) while the core builds them. Local mode only. It extends
`2026-11-28-work-three-levels-design.md` (the «Work spec» below) and `2026-12-03-work-soggetti-members-design.md` (the
«members spec»), and changes nothing online. The owner drew its line on 7 December (G-687…G-690, the next section).

The decisions it rests on:

- **G-663**: the order of the gestionale's backend blocks is B1 + B5, then B3 time and fees, then B2 documents, then B4
  templates. This design covers B3.
- **G-636**: fees and invoices are records only, with no payment. A collection written here is a note that money came
  in: no money moves through LexCraft.
- **G-621, G-644**: client data never reach LexCraft's servers. What a client was asked and what he paid are client
  data by definition.
- **G-666, G-667**: who worked is a member of the firm. Roles and visibility are data, never a permission.
- **G-638, G-639, G-641**: every field carries a data class and a mirror rule.
- The v4.1 prototype is the screens' reference: a practice's «Tempi e compensi» tab and its «Conti della pratica», the
  «Compensi» page («Da fatturare», «Tempi e spese», «Documenti e incassi»), and the Quadro's «Ore della settimana»,
  «Ore per giorno», «Da fatturare» and «Emesso per mese». The fields below are the ones it shows.

## Where B3 stops: decided on 7 December (G-687…G-690)

B3 could grow into an invoicing program. It stops at **what the firm did, what it asked, and what came in**, as
records. The owner's words:

- **G-687**: «Solo registrazioni: tempi e spese, una tariffa oraria per membro, documenti di compenso con un importo,
  incassi e totali; fuori IVA, cassa, ritenuta, PDF e righe, numerazione fiscale, parametri forensi, scadenze di
  pagamento». With a note: «riagganciamoci ai calcolatori di mcp-legal-it» (§12).
- **G-688**: a collection is a record of its own.
- **G-689**: «Due registrazioni separate, collegate»: a proforma and its invoice are two records, linked.
- **G-690**: «Anche una tariffa per pratica»: a rate per member, a rate per practice, and one on the single entry.

**Inside the line:**

- time and expense entries on a practice, with who, when, how long or how much, and whether they are to be charged;
- an hourly rate per member and per practice, to turn time into money;
- fee documents as records: a proforma or an invoice, with its recipient, its reason, one amount, the date it was
  issued, and the entries it covers; an invoice may follow a proforma;
- collections: a date and an amount, on a document or as an advance on the practice;
- the totals the screens show, computed by the server.

**Outside the line, deferred with G-636:**

- any tax on a document: VAT, the lawyers' fund contribution, withholding, stamp duty. A document has one amount, the
  one the lawyer writes;
- the document itself as a page: no layout, no PDF, no lines with prices, no XML file for an intermediary;
- any fiscal numbering. An invoice's number is typed by the lawyer, as his invoicing program gave it;
- **payment deadlines**: a document has no due date, nothing is «overdue», and no alert is raised on one;
- the fee agreement beyond the two quote fields a practice already has (`quoteStatus`, `quoteAmountCents`);
- fees computed from the forensic parameters as part of this block (§12: a document may later be prefilled from the
  calculators' tables, read by the app with an engine of its own, G-695), a table of rates with dates of validity, a rate per
  kind of work;
- a timer kept by the server (the page may keep one and write the entry when it stops);
- reports beyond the totals below.

## Risks first

- **Everything here is client data.** How long a firm worked for a client, what it asked and what it was paid.
  - Every table is in the local fragment (`prisma/local/work.prisma`); the online schema names none of them.
  - `/api/work` is mounted only under `LOCAL_MODE`. Online it answers 404. Tests prove both (§10).
  - Every amount, every duration and every date is `personal; mirror: confirm`, as `quoteAmountCents` already is. A
    reference to a member or to a subject is `personal; never`. A description is free text and may name anybody: it is
    `pseudonymisable; pseudonymise`, as a diary entry's text.
- **No amount leaves the file by a side door.** The change log keeps amounts, as it keeps every field, and it is never
  mirrored. The lines the server writes on stderr carry counts of rows only, and no refusal repeats what was sent.
- **Rounding.** A duration is whole minutes and an amount is whole cents, always. The value of a time entry is rounded
  once, on the entry, half up; every total is a sum of entries already rounded. So a document's amount is the sum of
  the lines the lawyer sees, to the cent.
- **Money that changes after the fact.** A rate may be set late, or changed, on a member or on a practice. An entry
  not yet on an issued document follows the rate that applies to it as it is now; an entry on an issued document does
  not move again (§2.2). An issued document's amount is written on it and never recomputed.
- **Two numbers that must not be confused.** «Da fatturare» is what the entries are worth. «Emesso» is what the
  documents say. They differ whenever the lawyer writes his own amount on a document (a flat fee, a discount). §6
  gives each total one definition, and every screen uses it.
- **One request for money, two records.** A proforma and the invoice that follows it ask the same money once. Every
  total counts the pair once (§4.3, §6): a total that summed both would double what the firm is owed.
- **A large register.** Entries will be the largest table of Work: ten a day for ten years is tens of thousands of
  rows. No query takes a list of ids that grows with the register (SQLite takes 999 values per statement, and Prisma
  does not split an ordered query, a count or a relation load: `src/work/chunks.ts`). The lists are paged and the
  totals are read by register and by practice.
- **How large an amount may be.** An amount of B3 is whole cents, not negative, at most one billion euro (10^11
  cents, `v.money`): a bound of its own, lower than the one of Work's other amounts (`v.cents`, 10^14). Measured on the
  local file: a money column takes either through Prisma, but the database's sum of amounts that passes what a number
  holds exactly (2^53) is an error Prisma throws, not a wrong figure, and every page that totals them would answer 500
  until a row is trashed. Ninety-one rows at 10^14 reach it; at 10^11 it takes ninety thousand. A total is a sum of
  rows, computed and never stored.

## 1. What is added, in one table

| Thing | Table | In Italian, on the screens |
| --- | --- | --- |
| A piece of work or a cost, on a practice | `WorkEntry` | «voce»: «tempo», «spesa» |
| A member's hourly rate, and a practice's | `WorkMember.hourlyRateCents`, `WorkPractice.hourlyRateCents` | «tariffa oraria» |
| A request for money, as a record | `WorkFeeDocument` | «documento di compenso»: «proforma», «parcella» |
| Money that came in | `WorkCollection` | «incasso» |

A member and a practice gain one field each (§3). A practice's two quote fields stay as they are, and its «Preventivo»
line is read from them.

## 2. Entries

### 2.1 `WorkEntry`

| Field | Type | Class; mirror | Notes |
| --- | --- | --- | --- |
| `id` | uuid | non-personal; yes | |
| `registerId` | uuid | non-personal; yes | |
| `practiceId` | uuid | non-personal; yes | Always: an entry belongs to a practice |
| `proceedingId` | uuid? | non-personal; yes | Of the same practice |
| `eventId` | uuid? | non-personal; yes | The event the work was for; its proceeding is then the event's |
| `kind` | `time` \| `expense` | non-personal; yes | Never changes |
| `date` | day | personal; confirm | The day of the work or of the cost |
| `minutes` | int? | personal; confirm | Time only: 1 to 1440 |
| `amountCents` | int? | personal; confirm | Expense only: more than zero |
| `rateCents` | int? | personal; confirm | Time only: this entry's own hourly rate. Empty, the practice's or the member's (§2.2) |
| `memberId` | uuid? | personal; never | Who worked, or who paid the cost. Time always has one |
| `description` | text, ≤ 500 | pseudonymisable; pseudonymise | |
| `billable` | boolean | non-personal; yes | To be charged to the client. Default true |
| `feeDocumentId` | uuid? | non-personal; yes | The document that covers it |
| `version`, `createdAt`, `updatedAt`, `deletedAt` | | as every Work row | |

- A member that is given an entry exists and has not left the firm, as for a practice's responsible. A write without
  `memberId` takes the session's member.
- An entry has no code. It is addressed by its id, and it is never shown in the web mirror by itself.

### 2.2 What a time entry is worth

- The **applied rate** is the first of these that is written: the entry's own `rateCents`, the practice's
  `hourlyRateCents`, the member's `hourlyRateCents`. Otherwise none.
  - The entry wins: it is what the lawyer said of that piece of work.
  - The practice comes before the member: a rate written on a practice is what was agreed with that client for that
    matter, whoever works on it; a member's rate is the firm's own, for where nothing was agreed.
- The **value** is `minutes × applied rate ÷ 60`, rounded half up to the cent: `floor((minutes × rate + 30) / 60)`,
  in whole numbers, so that the web's fake data and the server agree to the cent. With no applied rate the entry has no
  value: it counts its minutes everywhere and nothing in money, and the totals say how many minutes are in that state
  (`unratedMinutes`), so that a low «Da fatturare» is never silent.
- **When its document is issued**, the applied rate is written on the entry. From then on the entry follows neither
  the practice's rate nor the member's: on an issued document it is worth what its own rate says. An entry that had no
  applied rate stays without one, and is worth nothing while its document is issued, whatever rate comes later;
  reopened, it follows the rates again. A zero is never written for it: a zero on an entry is the lawyer's own (the
  work is not charged), and would outlive the reopening.
- An expense is worth its `amountCents`.

### 2.3 Where an entry stands

`billing`, computed, never stored:

| `billing` | When | On the screens |
| --- | --- | --- |
| `not_billable` | `billable` is false | «Non fatturabile» |
| `to_bill` | billable, on no document, or on one that is in the trash | «Da fatturare»; an expense: «Anticipata» |
| `drafted` | on a draft | «In bozza» |
| `billed` | on an issued document | «Fatturato» |

- Only a billable entry is on a document. Making an entry not billable takes it off a draft.
- An entry on an issued document is not changed and not trashed: 409 `entry_billed`. The lawyer reopens the document
  first (§4.2).

## 3. Rates

- `WorkMember.hourlyRateCents`: int?, `personal; never`, as the rest of a member. `POST /members` and
  `PATCH /members/:id` take it, and `Member` carries it.
- `WorkPractice.hourlyRateCents`: int?, `personal; confirm`, as the practice's quote amount. `POST /practices` and
  `PATCH /practices/:code` take it, and a practice's answer carries it.

Empty means no rate. With neither, and none on the entry, the time has no value until one is written (§2.2). A rate is
whole cents, at most 1,000,000,000 (ten million euro an hour): a day's minutes by the rate is then a whole number held
exactly, and a rate of zero is a rate (the work is not charged).

## 4. Fee documents

### 4.1 `WorkFeeDocument`

| Field | Type | Class; mirror | Notes |
| --- | --- | --- | --- |
| `id` | uuid | non-personal; yes | |
| `registerId`, `practiceId` | uuid | non-personal; yes | Always of one practice |
| `kind` | `proforma` \| `invoice` | non-personal; yes | Never changes |
| `proformaId` | uuid? | non-personal; yes | An invoice only: the proforma it follows (§4.3) |
| `status` | `draft` \| `issued` | non-personal; yes | |
| `number` | text | non-personal; yes | Given by the server: `P-002/01` (§4.4) |
| `invoiceNumber` | text?, ≤ 50 | personal; never | Typed by the lawyer; LexCraft numbers no invoice |
| `invoicedOn` | day? | personal; confirm | |
| `recipientSubjectId` | uuid? | personal; never | A subject of the address book |
| `reason` | text?, ≤ 300 | pseudonymisable; pseudonymise | «causale» |
| `amountCents` | int? | personal; confirm | The lawyer's own amount. Empty on a draft: the sum of its entries |
| `issuedOn` | day? | personal; confirm | |
| `notes` | text?, ≤ 2000 | pseudonymisable; pseudonymise | |
| `version`, `createdAt`, `updatedAt`, `deletedAt` | | as every Work row | |

### 4.2 Its life

1. **Draft.** Made empty, or with every entry of the practice that is to bill. Its entries can be added and taken
   off, and every field written. A practice has as many drafts as the lawyer makes.
2. **Issued** (`POST /fee-documents/:id/issue`). Refused with 409 `fee_document_incomplete` while something is
   missing; the answer and every read of a draft list what (`missing`):
   - `recipient`: no recipient;
   - `reason`: no reason;
   - `amount`: the amount is zero;
   - `invoiceNumber`: an invoice without its number or its date.

   At that instant the amount is written on the document, and the applied rate on each of its time entries. After it
   only `notes`, `invoiceNumber` and `invoicedOn` are written; anything else is 409 `fee_document_issued`.
3. **Reopened** (`POST /fee-documents/:id/reopen`): a draft again, with the amount and the rates it was issued with,
   for the lawyer to correct. Refused with 409 `fee_document_collected` while a collection is on it, and with 409
   `proforma_invoiced` while an invoice follows it (with both, the answer names the invoice: it goes first).
4. **In the trash**: a draft only (409 `fee_document_issued` otherwise). Its entries are to bill again while it is
   there, and come back to it with a restore unless another document took them.

**A write on an entry of a draft is a write on the draft.** An entry of a live draft that is changed, trashed or made
not billable gives the draft a new `version`, as a change of its set by the document's own routes does: an issue that
names the version a page read never writes an amount the lawyer did not see. A rate changed on a member or on a
practice does not: a draft with no amount of its own follows the rates (§2.2), and the page reads it again.

The change log holds each entry that joins or leaves a document, and each rate the issue writes, as the entries' own
routes log them: `entry`, under the practice's code, the document by its number.

What was collected is never a status: it is read from the collections (§5).

| `state`, computed | When | On the screens |
| --- | --- | --- |
| `draft` | status draft | «Bozza» |
| `issued` | issued, nothing collected | «Emesso» |
| `part_collected` | issued, less collected than its amount | «Incassato in parte» |
| `collected` | issued, at least its amount collected | «Incassato» |
| `invoiced` | a proforma an issued invoice follows | «Fatturato» |

### 4.3 Proforma and invoice: two records, linked

A proforma asks; the invoice is what the lawyer's invoicing program then issued. They are two records (G-689), and one
request for money.

- An invoice is made by itself, with its own entries, or **from a proforma** (`proformaId`): of the same practice,
  issued, and with no other live invoice following it (409 `proforma_invoiced`).
- An invoice that follows a proforma starts as its copy: the recipient, the reason and the amount, each the lawyer's to
  change while it is a draft. It has **no entries of its own**: what it covers is what its proforma covers, read
  through it.
- **The pair counts once.** Once the invoice is issued, the proforma is `invoiced`: its amount is no longer among what
  was issued, and it has nothing outstanding. The invoice counts, with its own amount.
- **What was collected on the proforma is collected on the invoice.** The usual order is the proforma, its payment,
  then the invoice: the invoice of a paid proforma is born collected. A collection may also be written on the invoice.
- An invoice in the trash, or still a draft, leaves its proforma as it was.
- A proforma that an invoice follows is not reopened (409 `proforma_invoiced`): the invoice goes first.

### 4.4 The number

`number` is the practice's code, a slash and a counter of two digits or more: `P-002/01`, `P-002/02`. The counter is
the practice's, it counts every document ever made for it, and a number is never given twice, whatever happened to the
document. It is a label for the firm, not a fiscal number, and gaps are expected. The page writes «Proforma P-002/01»
or «Parcella n. 14/2026 (P-002/01)».

### 4.5 The recipient and the address book

The recipient is a subject of the address book (the subjects spec), live when it is given to a document.

- A subject that a live document of a live practice names as its recipient is **in use**, as one a party names: it is
  not trashed (409 `subject_in_use`). The refusal says what names it only when that is in the session's register: for
  a party or a document of another account's register it says that the subject is in use, and no more.
- Two subjects merged: every document the one that goes was the recipient of names the one that stays, a draft and an
  issued one alike. An issued document says who was asked, not how the address book spelled him that day.
- A practice that comes back from the trash brings back the recipients of its documents, as it does its parties'
  subjects.
- A draft that comes back from the trash after its recipient went there still says who it was, and lists `recipient`
  as missing.

## 5. Collections

### 5.1 `WorkCollection`

| Field | Type | Class; mirror | Notes |
| --- | --- | --- | --- |
| `id` | uuid | non-personal; yes | |
| `registerId`, `practiceId` | uuid | non-personal; yes | |
| `feeDocumentId` | uuid? | non-personal; yes | Empty: an advance on the practice |
| `date` | day | personal; confirm | |
| `amountCents` | int | personal; confirm | More than zero |
| `note` | text?, ≤ 300 | pseudonymisable; pseudonymise | «Acconto» |
| `version`, `createdAt`, `updatedAt`, `deletedAt` | | as every Work row | |

- A collection on a document is of the document's practice, and the document is issued: 409 `fee_document_draft`
  otherwise.
- An advance can be given a document later, and taken off one, with a `PATCH`.
- A collection is written on a proforma or on an invoice. What the two of a pair collected is one sum (§4.3).
- More may be collected than was asked. Nothing is outstanding then, and nothing is refused: it is a record.

## 6. The totals, each defined once

`Accounts`, for one practice or for all the practices of a scope. Every row counted is live, of a live practice.

| Field | What it sums |
| --- | --- |
| `minutes` | the minutes of every time entry |
| `timeCents` | the value of every billable time entry |
| `expensesCents` | every expense, billable or not |
| `toBillMinutes` | the minutes of the time entries that are `to_bill` or `drafted` |
| `toBillCents` | the value of the entries that are `to_bill` or `drafted`: time and expenses |
| `unratedMinutes` | of `toBillMinutes`, the ones with no applied rate |
| `issuedCents` | the amounts of the issued documents, a pair counted once: a proforma an issued invoice follows is left out |
| `collectedCents` | every collection, on a document or not |
| `outstandingCents` | for each document counted in `issuedCents`, its amount less what was collected on it and, for an invoice, on its proforma; never below zero |

On the screens: «Tempi» is `timeCents`, «Fatturato» is `issuedCents`, «Incassato» is `collectedCents`, «Da fatturare»
is `toBillCents`.

## 7. The scopes

As in the members spec, `scope=firm|mine` is a way of looking, never a permission.

- On entries and on the hours, `mine` is the entries whose member is the session's.
- On documents, collections and totals, `mine` is the practices the session's member is responsible or collaborator
  of, as in the practices' list.
- `member=<id>` narrows entries, and the list of what is to bill, to one member's entries.

Whether a role sees the fees at all is for the page to decide from the member's role: the server refuses nobody
(G-667).

## 8. The routes

The routes follow the rules of the members spec, §6: under `/api/work`, local mode only, zod on bodies and queries,
fixed Italian messages, a `version` on every write, uuids checked by a `router.param` guard.

| Area | Routes |
| --- | --- |
| Entries | `GET /entries`: filters `practice` (a code), `member`, `kind`, `billing`, `from`, `to`, `scope`; newest first; paged by `cursor`, 100 a page.<br>`POST /entries`; `PATCH /entries/:id`; `DELETE /entries/:id?version=`; `POST /entries/:id/restore` |
| Fee documents | `GET /fee-documents`: filters `practice`, `kind`, `state`, `scope`; drafts first, then newest issued; paged by `cursor`, 50 a page. `state` is read, not stored: it filters a page's own rows, so a page may hold fewer than 50, or none, while `nextCursor` says that more follow.<br>`POST /fee-documents`, by itself or with `proformaId`; `GET /fee-documents/:id` (with its entries and collections, an invoice's read through its proforma); `PATCH /fee-documents/:id`.<br>`POST /fee-documents/:id/take`: every entry of its practice that is to bill joins the draft.<br>`POST /fee-documents/:id/issue`; `POST /fee-documents/:id/reopen`.<br>`DELETE /fee-documents/:id?version=`; `POST /fee-documents/:id/restore` |
| Collections | `GET /collections`: filters `practice`, `from`, `to`, `scope`; newest first; paged by `cursor`, 100 a page.<br>`POST /collections`; `PATCH /collections/:id`; `DELETE /collections/:id?version=`; `POST /collections/:id/restore` |
| A practice | `GET /practices/:code/accounts`: `PracticeAccounts`, for the «Tempi e compensi» tab.<br>`GET /views/practice/:code` gains `accounts: Accounts`, for «Conti della pratica» |
| Compensi | `GET /views/to-bill`: filters `scope`, `member`. One row per practice with something to bill |
| Quadro | `GET /views/hours`: `from`, `to` (at most 62 days), `scope`. Minutes per day.<br>`GET /views/fees`: `scope`, `months` (1 to 12, default 4). The totals and what was issued and collected per month |
| Rates | `POST /members` and `PATCH /members/:id` take `hourlyRateCents`, and `Member` carries it. `POST /practices` and `PATCH /practices/:code` take `hourlyRateCents`, and a practice's answer carries it |

Which screen calls what:

| Screen | Calls |
| --- | --- |
| Practice, «Tempi e compensi» | `GET /practices/:code/accounts`, `GET /entries?practice=`, `GET /fee-documents?practice=`, `GET /collections?practice=` |
| «Registra un tempo», «Aggiungi una spesa» | `POST /entries` |
| «Prepara il proforma dai tempi» | no draft: `POST /fee-documents` with `take: true`; a draft exists: `POST /fee-documents/:id/take` |
| «Registra l'incasso» | `POST /collections` with the document's id |
| «Registra la parcella» of a proforma | `POST /fee-documents` with `kind: 'invoice'` and `proformaId` |
| Compensi, «Da fatturare» | `GET /views/to-bill` |
| Compensi, «Tempi e spese» | `GET /entries`, with `member` for «Persona» |
| Compensi, «Documenti e incassi» | `GET /fee-documents`, `GET /collections` |
| Quadro, «Ore della settimana», «Ore per giorno» | `GET /views/hours` |
| Quadro, «Da fatturare», «Emesso per mese» | `GET /views/fees` |

## 9. The types (TypeScript), as the routes answer them

`MemberRef` is the members spec's. A day is `YYYY-MM-DD`. Every amount is whole cents, every duration whole minutes.

```ts
type Day = string;
type EntryKind = 'time' | 'expense';
type EntryBilling = 'not_billable' | 'to_bill' | 'drafted' | 'billed';
type FeeDocumentKind = 'proforma' | 'invoice';
type FeeDocumentState = 'draft' | 'issued' | 'part_collected' | 'collected' | 'invoiced';
type FeeDocumentMissing = 'recipient' | 'reason' | 'amount' | 'invoiceNumber';

/** A practice, a proceeding or an event, as a row names it: the code, never a name. */
interface CodeRef { code: string }
/** A subject of the address book, as a row names it: its id, and its name as it is now. New here. */
interface SubjectRef { id: string; name: string }
interface FeeDocumentRef { id: string; number: string; kind: FeeDocumentKind; state: FeeDocumentState }

interface Entry {
  id: string;
  version: number;
  kind: EntryKind;
  practice: CodeRef;
  proceeding: CodeRef | null;
  event: CodeRef | null;
  date: Day;
  /** Time only; null on an expense. */
  minutes: number | null;
  /** Expense only; null on time. */
  amountCents: number | null;
  /** Time only: the entry's own rate, null when it follows its practice's or its member's. */
  rateCents: number | null;
  /** Time only: the rate the value was computed with, null when there is none. */
  appliedRateCents: number | null;
  /** What the entry is worth: time by its applied rate, an expense by its amount. Null for time with no rate. */
  valueCents: number | null;
  member: MemberRef | null;
  description: string;
  billable: boolean;
  billing: EntryBilling;
  feeDocument: FeeDocumentRef | null;
  createdAt: string;
  updatedAt: string;
}

interface EntryInput {
  /** On creation only. */
  kind: EntryKind;
  /** On creation only: a practice's code. */
  practice: string;
  proceeding?: string | null;
  event?: string | null;
  date: Day;
  minutes?: number;
  amountCents?: number;
  rateCents?: number | null;
  /** Omitted on creation: the session's member. */
  memberId?: string | null;
  description: string;
  billable?: boolean;
}
/** `PATCH /entries/:id`: any of the fields but `kind` and `practice`, with the version read. */
type EntryPatch = Partial<Omit<EntryInput, 'kind' | 'practice'>> & { version: number };

interface EntriesPage { entries: Entry[]; nextCursor: string | null }

interface FeeDocument {
  id: string;
  version: number;
  kind: FeeDocumentKind;
  status: 'draft' | 'issued';
  state: FeeDocumentState;
  number: string;
  practice: CodeRef;
  /** On an invoice: the proforma it follows. */
  proforma: FeeDocumentRef | null;
  /** On a proforma: the live invoice that follows it, a draft included. */
  invoice: FeeDocumentRef | null;
  invoiceNumber: string | null;
  invoicedOn: Day | null;
  recipient: SubjectRef | null;
  reason: string | null;
  /** What the document amounts to: the lawyer's own amount, or on a draft without one the sum of its entries. */
  amountCents: number;
  /** True when the lawyer wrote the amount; false when it follows the entries. Always true once issued. */
  amountSet: boolean;
  /** The sum of its entries, whatever the amount says. An invoice that follows a proforma reads its proforma's. */
  entriesCents: number;
  entriesMinutes: number;
  entriesCount: number;
  issuedOn: Day | null;
  /** What was collected on it; on an invoice, on its proforma too. */
  collectedCents: number;
  /** The day of its latest collection. */
  collectedOn: Day | null;
  /** Its amount less what was collected, never below zero; zero on a draft and on an invoiced proforma. */
  outstandingCents: number;
  /** What keeps a draft from being issued; empty once issued. */
  missing: FeeDocumentMissing[];
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}
/** `GET /fee-documents/:id`. */
interface FeeDocumentDetail extends FeeDocument { entries: Entry[]; collections: Collection[] }

interface FeeDocumentInput {
  /** On creation only: a practice's code. */
  practice: string;
  /** On creation only. */
  kind: FeeDocumentKind;
  /** On creation only, an invoice's: the issued proforma it follows. Never with `take` or `entryIds`. */
  proformaId?: string;
  /** On creation only: true takes every entry of the practice that is to bill. Never together with `entryIds`. */
  take?: boolean;
  /** The whole set of its entries, a draft's only: billable entries of its practice, on no other live document. */
  entryIds?: string[];
  recipientSubjectId?: string | null;
  reason?: string | null;
  /** Null gives the amount back to the entries, a draft's only. */
  amountCents?: number | null;
  invoiceNumber?: string | null;
  invoicedOn?: Day | null;
  notes?: string | null;
}
type FeeDocumentPatch = Partial<Omit<FeeDocumentInput, 'practice' | 'kind' | 'proformaId' | 'take'>> & { version: number };
interface FeeDocumentIssue { version: number; issuedOn: Day }
interface FeeDocumentsPage { documents: FeeDocument[]; nextCursor: string | null }

interface Collection {
  id: string;
  version: number;
  practice: CodeRef;
  feeDocument: FeeDocumentRef | null;
  date: Day;
  amountCents: number;
  note: string | null;
  createdAt: string;
  updatedAt: string;
}
interface CollectionInput {
  /** One of the two on creation: a document's id, or for an advance a practice's code. */
  feeDocumentId?: string | null;
  practice?: string;
  date: Day;
  amountCents: number;
  note?: string | null;
}
type CollectionPatch = Partial<Omit<CollectionInput, 'practice'>> & { version: number };
interface CollectionsPage { collections: Collection[]; totalCents: number; nextCursor: string | null }

/** §6. */
interface Accounts {
  minutes: number;
  timeCents: number;
  expensesCents: number;
  toBillMinutes: number;
  toBillCents: number;
  unratedMinutes: number;
  issuedCents: number;
  collectedCents: number;
  outstandingCents: number;
}

/** `GET /practices/:code/accounts`. */
interface PracticeAccounts {
  practice: CodeRef;
  accounts: Accounts;
  /** The practice's quote, from the two fields it already has. */
  quote: { status: string | null; amountCents: number | null };
  /** The practice's own hourly rate, for «Tariffa oraria»; null when it has none. */
  rateCents: number | null;
  /** The hourly rate of the practice's responsible, which applies to his time when the practice has none. */
  responsibleRateCents: number | null;
  /** The practice's drafts that take entries, for «Prepara il proforma»: with one, the page adds to it. An invoice that follows a proforma is not among them. */
  drafts: FeeDocumentRef[];
}

/** `GET /views/to-bill`. */
interface ToBill {
  practices: Array<{
    practice: CodeRef;
    minutes: number;
    timeCents: number;
    expensesCents: number;
    totalCents: number;
    unratedMinutes: number;
    /** Who the entries to bill are of: who worked, and who paid an expense. */
    members: MemberRef[];
    drafts: FeeDocumentRef[];
  }>;
  totalCents: number;
}

/** `GET /views/hours`. One row per day of the range, the empty days included. */
interface Hours { from: Day; to: Day; days: Array<{ date: Day; minutes: number }>; totalMinutes: number }

/** `GET /views/fees`. The months are whole calendar months in Rome, the current one last. */
interface Fees {
  accounts: Accounts;
  /** `month` is `YYYY-MM`: what was issued, by `issuedOn`, and collected, by a collection's date, in it. */
  months: Array<{ month: string; issuedCents: number; collectedCents: number }>;
}
```

A practice's name is not in these answers: a row names its practice by code, and the page has the practices' list. A
recipient is named, since a document without its recipient's name says nothing.

## 10. Errors

Bodies are `{ detail, error? }`, and a validation refusal `{ detail, errors: [{ field, message }] }`, as everywhere in
Work. New `error` values, all 409:

| `error` | When |
| --- | --- |
| `entry_billed` | a change to, or the trashing of, an entry on an issued document |
| `fee_document_incomplete` | issuing a draft with something missing: the body also carries `missing`, and nothing was written. Also leaving an issued invoice without its number or date |
| `fee_document_issued` | a change an issued document does not take, or its trashing |
| `fee_document_draft` | a collection on a draft; an invoice from a proforma that is not issued, or restored to one that is a draft again |
| `fee_document_collected` | reopening a document a collection is on |
| `proforma_invoiced` | a second invoice from a proforma that a live one follows; reopening a proforma an invoice follows |

400 for what cannot be: time without minutes, without a member or with an amount; an expense without an amount, or
with minutes or a rate; a proceeding or an event of another practice, or a proceeding that is not the event's; in a
document's set, an entry of another practice, not billable, or on another live document; `take` together with
`entryIds`; a `proformaId` on a proforma, with `take` or `entryIds`, or that names no proforma of the practice; `take`
or `entryIds` on an invoice that follows a proforma; an invoice restored while its proforma is in the trash; a
collection with neither a document nor a practice, or with both, or given a document of another practice; an amount
past the bound.

404 for an id or a code that is not there, in the trash, or of another register.

## 11. Tests

- **Online**: every route of §8 answers 404 on the online server; the online schema names none of the three tables;
  the online type check includes none of the new files.
- **Classes**: every field of the three tables has its class, and the ones of §2.1, §4.1 and §5.1 are what the
  fragment says.
- **Value and rounding**: a table of minutes and rates against the cents expected, the half cent included; a total is
  the sum of its entries' values, never the value of the summed minutes.
- **The rate**: the entry's own before the practice's before the member's; an entry follows the rate that applies
  until its document is issued, then no more; reopening keeps what was written.
- **A document's life**: each transition of §4.2, each refusal, the number never given twice.
- **A proforma and its invoice**: the invoice starts as the proforma's copy and has no entries of its own; the pair
  is counted once in every total, before and after the invoice is issued; what was collected on the proforma is
  collected on the invoice; a second invoice and a reopened proforma are refused; an invoice in the trash leaves the
  proforma as it was.
- **The totals**: each field of `Accounts` on a fixture built by hand, with an advance, a document paid in two, a
  document paid too much, an entry with no rate, a trashed draft, a trashed practice, a proforma with its invoice.
- **Scopes**: `mine` on each route, with two members.
- **A large register**: 1,100 practices with entries and documents, every list and every total answering.
- **The canary**: no amount, no description and no name in a refusal or on stderr.
- **The contract**: the serializers are held to these types at compile time, and a test holds the answers' keys at
  run time, as for B5.

## 12. A fee from the forensic parameters: the same tables, read by the app (G-695)

The owner's note to G-687: «riagganciamoci ai calcolatori di mcp-legal-it». B3 computes no fee from the parameters, and
stores no tax. A fee document may later be **prefilled** from the forensic parameters. Where that calculation runs was
decided twice: G-691 put it inside the app once the app shipped Python; G-694 then ruled Python out of the app. The
owner decided again on 8 December:

- **G-695**: the tables of `mcp-legal-it` become **data files** (bands, percentages); the app reads **the same files**,
  brought up to date by the app's automatic updates, with **a small engine of its own, verified against
  `mcp-legal-it`**. The community corrects one place.

So:

- **One source of the figures: `mcp-legal-it`.** A table is corrected there, by an issue or a pull request of whoever
  knows the field best, and nowhere else. The app carries a copy of the file, never an edit of it.
- **Two engines, one result.** The Python tools stay what they are; the app gets a small engine (TypeScript, in the
  app's own server) that reads the same file and gives **the same figure to the cent**, proven by the cases
  `mcp-legal-it` publishes with each release (§12.4).
- **Nothing is sent online for a fee.** The value of a claim, a phase and a level stay on the computer: the engine runs
  inside the app, offline. LexCraft's servers never compute a fee for a practice.
- **No tax.** VAT, the fund contribution and withholding stay out (G-687): the engine computes the fee only.

Nothing of this section is built in B3. It is the design the later work starts from.

### 12.1 What exists

In `mcp-legal-it` (vendored here at `vendor/mcp-legal-it`, Apache-2.0), the tools read one file,
`src/data/parametri_forensi.json`, with a `_vintage` block (the date it was updated, its source, how it was checked):

| Tool | Table it reads | What the code adds to the table |
| --- | --- | --- |
| `parcella_avvocato_civile` | `civile.scaglioni`: per band (`fino_a`), per phase (`studio`, `introduttiva`, `istruttoria`, `decisionale`), `min`, `medio`, `max` | above the last closed band, +30% on the previous band for each doubling (art. 6 co. 1), rounded to the euro half up, `min`/`max` = medium ∓ 50% |
| `parcella_avvocato_penale` | `penale.competenze`, by authority and phase | — |
| `parcella_stragiudiziale` | `stragiudiziale.scaglioni`, and `percentuali_oltre_520000.fasce` | above 520,000 euro the bracket's percentage on the whole value (art. 22, Tab. 25), medium rounded to the euro, `min`/`max` ∓ 50% |
| volontaria giurisdizione | `volontaria_giurisdizione.scaglioni` | — |
| `compenso_orario` | none | rate × time |

None takes a name. The tabular fees are indicative by the tool's own words (a court may vary them by up to 50%).

Two things are in the code and not in the file today: the rule above the last band (civil and out-of-court) and the
rounding (half up, to the euro for the tables, to the cent for a sum). A second engine can only agree with the first
if both are written down as data or as a short algorithm that both follow (§12.4).

### 12.2 What a prefill is

- On a draft, «Suggerisci dai parametri»: the lawyer chooses the kind (civil, criminal, out of court, voluntary), the
  value (the proceeding already has `valueCents`), the phases and the level, and gets an amount, with the band it
  fell in.
- **The amount is a suggestion.** It fills the draft's `amountCents` only when the lawyer confirms it, and he may
  change it.
- **What is kept beside it**: one line in the document's `notes`, written by the page from the engine's answer
  («DM 55/2014, scaglione …, fasi …, livello medio; tabelle aggiornate al …, versione …»), and nothing else. A year
  later the firm knows which table gave the figure.

### 12.3 How the file reaches the app

- **In the app's build.** Each release of the app carries the file of a pinned release of `mcp-legal-it`, with its
  version and its SHA-256. The automatic updates bring a newer file with a newer app; the app never downloads a table
  by itself, and never from a place other than its own update.
- **Checked at build time.** The build refuses a file whose fingerprint is not the release's, or whose schema
  version the engine does not know, and runs the release's cases against the engine (§12.4): a disagreement of one
  cent stops the build.
- **Shown.** The prefill dialog says the date the tables were updated (`_vintage.aggiornato_al`) and the version, as
  the note does.
- **Pinning.** The core already pins `mcp-legal-it` as a submodule; the app pins the same release, so the server's
  tools and the app's engine read the same figures. Moving it is one pull request in each, as for any pin.

### 12.4 What is needed from `mcp-legal-it`

For the line that keeps `mcp-legal-it`; nothing here changes its tools.

1. **The file as a contract.** `parametri_forensi.json` with a `schema_version` and a JSON Schema beside it, published
   with each release. A change of shape is a new schema version; a corrected figure is a new release with its
   changelog line («tabella civile, scaglione fino a 26.000, fase istruttoria: …»).
2. **The rules that are in code, written down.** The rule above the last band (civil: +30% per doubling; out of court:
   the bracket's percentage on the whole value) and the rounding (to the euro half up for a table's figure, to the
   cent half up for a sum; `min` and `max` as medium × 0.5 and × 1.5 rounded). Either as data in the file (a `regole`
   block) or as a short section of the README that both engines cite. The first is better: a change of rule then
   travels with the file.
3. **Golden cases with each release.** A file of cases (`parametri_forensi.cases.json`): the inputs (kind, value,
   phases, level, authority) and the output of the Python tool to the cent, generated by the tools themselves, a few
   hundred covering every band's edges (just under, on, just over each `fino_a`), every phase, every level, above the
   last band with one and several doublings, and each criminal authority. The app's engine must reproduce them all.
4. **A version and a fingerprint** per release, so the app can say which tables it holds.
5. **The licence travels with it.** Apache-2.0: the app ships the file with its notice and attribution.

### 12.5 What B3 leaves ready for it

Nothing but what it has: `amountCents` set by the lawyer, `notes`, and a proceeding's `valueCents`. No field, no route
and no table is added for the prefill in B3. The engine, the dialog and the build check come in their own pull
requests, after `mcp-legal-it` publishes §12.4.

## 13. Pull requests

1. This contract, with the owner's four answers. Docs only.
2. The plan; the schema and its migration (three tables, the two rates); entries, the rates, the hours.
3. Fee documents and collections, a proforma and its invoice, the totals, the practice's accounts and the two views.

Each with its tests, the classes, and a review; an attack review on the second, which is the first to store amounts.
