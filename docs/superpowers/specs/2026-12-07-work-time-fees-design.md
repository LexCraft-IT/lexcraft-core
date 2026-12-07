# Work: time, expenses and fee documents (B3), in the desktop app only

Status: contract, 7 December 2026. Tables, routes and response shapes come first, so that the web can build its
screens on fake data with the same shapes (`fakeWorkApi`) while the core builds them. Local mode only. It extends
`2026-11-28-work-three-levels-design.md` (the «Work spec» below) and `2026-12-03-work-soggetti-members-design.md` (the
«members spec»), and changes nothing online. **Nothing here is built before the owner has drawn the line of the next
section.**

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

## Where B3 stops: for the owner

B3 could grow into an invoicing program. The line proposed here keeps it to **what the firm did, what it asked, and
what came in**, as records.

**Inside the line:**

- time and expense entries on a practice, with who, when, how long or how much, and whether they are to be charged;
- one hourly rate per member, to turn time into money;
- fee documents as records: a proforma or an invoice, with its recipient, its reason, one amount, the dates it was
  issued and falls due, and the entries it covers;
- collections: a date and an amount, on a document or as an advance on the practice;
- the totals the screens show, computed by the server.

**Outside the line, deferred with G-636:**

- any tax on a document: VAT, the lawyers' fund contribution, withholding, stamp duty. A document has one amount, the
  one the lawyer writes;
- the document itself as a page: no layout, no PDF, no lines with prices, no XML file for an intermediary;
- any fiscal numbering. An invoice's number is typed by the lawyer, as his invoicing program gave it;
- the fee agreement beyond the two quote fields a practice already has (`quoteStatus`, `quoteAmountCents`);
- fees computed from the forensic parameters, a table of rates with dates of validity, a rate per practice or per kind
  of work;
- a timer kept by the server (the page may keep one and write the entry when it stops);
- alerts on an overdue document, and reports beyond the totals below.

**Three choices inside the line.** Each changes a table, so each is asked before the tables are written.

1. **A collection is a row of its own, or a date and an amount on the document?**
   - (a) A row of its own. An advance asked before any document can be written down, and so can a document paid in
     two instalments. The prototype shows both: an «Acconto» with no document, and a list of «Incassi».
   - (b) One date and one amount on the document. One table less. An advance needs a document made for it, and a
     second instalment overwrites the first one's date.
   - **Recommended: (a).** The cost is one small table and four routes.
2. **A proforma that is later invoiced: one record, or two?**
   - (a) One record. The proforma becomes the invoice: the lawyer adds the invoice's number and date to it, and it
     keeps its entries, its amount and what was collected on it.
   - (b) Two records, the invoice pointing at its proforma. Every total must then skip a proforma that has an invoice,
     or the same money counts twice.
   - **Recommended: (a).** A firm that never writes a proforma makes the record an invoice from the start.
3. **A rate per member only?**
   - (a) One hourly rate per member, which a single entry may override.
   - (b) Also a rate per practice, which wins over the member's.
   - **Recommended: (a) now.** (b) is one column and one rule more, and can be added without changing what (a) stores.

The rest of this document is written for (a), (a), (a). §12 says what each other answer would change.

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
- **Money that changes after the fact.** A member's rate may be set late, or changed. An entry not yet on an issued
  document follows the member's rate as it is now; an entry on an issued document does not move again (§2.2). An
  issued document's amount is written on it and never recomputed.
- **Two numbers that must not be confused.** «Da fatturare» is what the entries are worth. «Emesso» is what the
  documents say. They differ whenever the lawyer writes his own amount on a document (a flat fee, a discount). §6
  gives each total one definition, and every screen uses it.
- **A large register.** Entries will be the largest table of Work: ten a day for ten years is tens of thousands of
  rows. No query takes a list of ids that grows with the register (SQLite takes 999 values per statement, and Prisma
  does not split an ordered query, a count or a relation load: `src/work/chunks.ts`). The lists are paged and the
  totals are read by register and by practice.
- **How large an amount may be.** The money columns of Work are `Int`, and `v.cents` today allows up to 10^14. The
  first pull request measures what a column takes through Prisma on the local file and holds every amount, old and
  new, to it. Until then the contract's bound is 2,000,000,000 cents a row.

## 1. What is added, in one table

| Thing | Table | In Italian, on the screens |
| --- | --- | --- |
| A piece of work or a cost, on a practice | `WorkEntry` | «voce»: «tempo», «spesa» |
| A member's hourly rate | `WorkMember.hourlyRateCents` | «tariffa oraria» |
| A request for money, as a record | `WorkFeeDocument` | «documento di compenso»: «proforma», «parcella» |
| Money that came in | `WorkCollection` | «incasso» |

Nothing of the Work spec changes. Of the members spec, a member gains one field (§3). A practice's two quote fields
stay as they are, and its «Preventivo» line is read from them.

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
| `rateCents` | int? | personal; confirm | Time only: this entry's own hourly rate. Empty, the member's (§2.2) |
| `memberId` | uuid? | personal; never | Who worked, or who paid the cost. Time always has one |
| `description` | text, ≤ 500 | pseudonymisable; pseudonymise | |
| `billable` | boolean | non-personal; yes | To be charged to the client. Default true |
| `feeDocumentId` | uuid? | non-personal; yes | The document that covers it |
| `version`, `createdAt`, `updatedAt`, `deletedAt` | | as every Work row | |

- A member that is given an entry exists and has not left the firm, as for a practice's responsible. A write without
  `memberId` takes the session's member.
- An entry has no code. It is addressed by its id, and it is never shown in the web mirror by itself.

### 2.2 What a time entry is worth

- The **applied rate** is the entry's `rateCents`, or else its member's `hourlyRateCents`, or else none.
- The **value** is `minutes × applied rate ÷ 60`, rounded half up to the cent: `floor((minutes × rate + 30) / 60)`,
  in whole numbers, so that the web's fake data and the server agree to the cent. With no applied rate the entry has no
  value: it counts its minutes everywhere and nothing in money, and the totals say how many minutes are in that state
  (`unratedMinutes`), so that a low «Da fatturare» is never silent.
- **When its document is issued**, the applied rate is written on the entry (zero when there was none). From then on
  the entry does not follow the member's rate.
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

`WorkMember.hourlyRateCents`: int?, `personal; never`, as the rest of a member. `POST /members` and
`PATCH /members/:id` take it, and `Member` carries it. Empty means no rate: the member's time has no value until one is
written.

## 4. Fee documents

### 4.1 `WorkFeeDocument`

| Field | Type | Class; mirror | Notes |
| --- | --- | --- | --- |
| `id` | uuid | non-personal; yes | |
| `registerId`, `practiceId` | uuid | non-personal; yes | Always of one practice |
| `kind` | `proforma` \| `invoice` | non-personal; yes | What the record is now (§4.3) |
| `status` | `draft` \| `issued` | non-personal; yes | |
| `number` | text | non-personal; yes | Given by the server: `P-002/01` (§4.4) |
| `invoiceNumber` | text?, ≤ 50 | personal; never | Typed by the lawyer; LexCraft numbers no invoice |
| `invoicedOn` | day? | personal; confirm | |
| `recipientSubjectId` | uuid? | personal; never | A subject of the address book |
| `reason` | text?, ≤ 300 | pseudonymisable; pseudonymise | «causale» |
| `amountCents` | int? | personal; confirm | The lawyer's own amount. Empty on a draft: the sum of its entries |
| `issuedOn` | day? | personal; confirm | |
| `dueOn` | day? | personal; confirm | |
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
   only `dueOn`, `notes`, `kind`, `invoiceNumber` and `invoicedOn` are written; anything else is 409
   `fee_document_issued`.
3. **Reopened** (`POST /fee-documents/:id/reopen`): a draft again, with the amount and the rates it was issued with,
   for the lawyer to correct. Refused with 409 `fee_document_collected` while a collection is on it.
4. **In the trash**: a draft only (409 `fee_document_issued` otherwise). Its entries are to bill again while it is
   there, and come back to it with a restore unless another document took them.

What was collected is never a status: it is read from the collections (§5).

| `state`, computed | When | On the screens |
| --- | --- | --- |
| `draft` | status draft | «Bozza» |
| `issued` | issued, nothing collected | «Emesso» |
| `part_collected` | issued, less collected than its amount | «Incassato in parte» |
| `collected` | issued, at least its amount collected | «Incassato» |

`overdueDays`: for an issued document with something outstanding and a `dueOn` before today in Rome, the days since;
otherwise null. «Scaduto da 12 giorni».

### 4.3 Proforma and invoice: one record

- A record is born a `proforma` or an `invoice`.
- A proforma becomes the invoice with a `PATCH` that sets `kind: 'invoice'`, `invoiceNumber` and `invoicedOn`, draft
  or issued. It keeps its number, its entries, its amount and its collections.
- An invoice goes back to a proforma the same way, for a mistake.
- An issued invoice always has its number and its date: a `PATCH` that would leave it without is 409
  `fee_document_incomplete`.

### 4.4 The number

`number` is the practice's code, a slash and a counter of two digits or more: `P-002/01`, `P-002/02`. The counter is
the practice's, it counts every document ever made for it, and a number is never given twice, whatever happened to the
document. It is a label for the firm, not a fiscal number, and gaps are expected. The page writes «Proforma P-002/01»
or «Parcella n. 14/2026 (P-002/01)».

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
| `issuedCents` | the amounts of the issued documents |
| `collectedCents` | every collection, on a document or not |
| `outstandingCents` | for each issued document, its amount less what was collected on it, never below zero |
| `overdueCents`, `overdueCount` | of the outstanding, the documents past their `dueOn` |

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
| Fee documents | `GET /fee-documents`: filters `practice`, `kind`, `state`, `scope`; drafts first, then newest issued; paged by `cursor`, 50 a page.<br>`POST /fee-documents`; `GET /fee-documents/:id` (with its entries and collections); `PATCH /fee-documents/:id`.<br>`POST /fee-documents/:id/take`: every entry of its practice that is to bill joins the draft.<br>`POST /fee-documents/:id/issue`; `POST /fee-documents/:id/reopen`.<br>`DELETE /fee-documents/:id?version=`; `POST /fee-documents/:id/restore` |
| Collections | `GET /collections`: filters `practice`, `from`, `to`, `scope`; newest first; paged by `cursor`, 100 a page.<br>`POST /collections`; `PATCH /collections/:id`; `DELETE /collections/:id?version=`; `POST /collections/:id/restore` |
| A practice | `GET /practices/:code/accounts`: `PracticeAccounts`, for the «Tempi e compensi» tab.<br>`GET /views/practice/:code` gains `accounts: Accounts`, for «Conti della pratica» |
| Compensi | `GET /views/to-bill`: filters `scope`, `member`. One row per practice with something to bill |
| Quadro | `GET /views/hours`: `from`, `to` (at most 62 days), `scope`. Minutes per day.<br>`GET /views/fees`: `scope`, `months` (1 to 12, default 4). The totals and what was issued and collected per month |
| Members | `POST /members` and `PATCH /members/:id` take `hourlyRateCents`; `Member` carries it |

Which screen calls what:

| Screen | Calls |
| --- | --- |
| Practice, «Tempi e compensi» | `GET /practices/:code/accounts`, `GET /entries?practice=`, `GET /fee-documents?practice=`, `GET /collections?practice=` |
| «Registra un tempo», «Aggiungi una spesa» | `POST /entries` |
| «Prepara il proforma dai tempi» | no draft: `POST /fee-documents` with `take: true`; a draft exists: `POST /fee-documents/:id/take` |
| «Registra l'incasso» | `POST /collections` with the document's id |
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
type FeeDocumentState = 'draft' | 'issued' | 'part_collected' | 'collected';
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
  /** Time only: the entry's own rate, null when it follows its member's. */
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
  invoiceNumber: string | null;
  invoicedOn: Day | null;
  recipient: SubjectRef | null;
  reason: string | null;
  /** What the document amounts to: the lawyer's own amount, or on a draft without one the sum of its entries. */
  amountCents: number;
  /** True when the lawyer wrote the amount; false when it follows the entries. Always true once issued. */
  amountSet: boolean;
  /** The sum of its entries, whatever the amount says. */
  entriesCents: number;
  entriesMinutes: number;
  entriesCount: number;
  issuedOn: Day | null;
  dueOn: Day | null;
  collectedCents: number;
  /** The day of its latest collection. */
  collectedOn: Day | null;
  outstandingCents: number;
  overdueDays: number | null;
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
  kind: FeeDocumentKind;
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
  dueOn?: Day | null;
  notes?: string | null;
}
type FeeDocumentPatch = Partial<Omit<FeeDocumentInput, 'practice' | 'take'>> & { version: number };
interface FeeDocumentIssue { version: number; issuedOn: Day; dueOn?: Day | null }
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
  overdueCents: number;
  overdueCount: number;
}

/** `GET /practices/:code/accounts`. */
interface PracticeAccounts {
  practice: CodeRef;
  accounts: Accounts;
  /** The practice's quote, from the two fields it already has. */
  quote: { status: string | null; amountCents: number | null };
  /** The hourly rate of the practice's responsible, for «Tariffa oraria»; null with no responsible or no rate. */
  responsibleRateCents: number | null;
  /** The practice's drafts, for «Prepara il proforma»: with one, the page adds to it. */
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
    /** Who the entries to bill are of. */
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
| `fee_document_incomplete` | issuing a draft with something missing, or leaving an issued invoice without its number or date. The body also carries `missing` |
| `fee_document_issued` | a change an issued document does not take, or its trashing |
| `fee_document_draft` | a collection on a draft |
| `fee_document_collected` | reopening a document a collection is on |

400 for what cannot be: time without minutes, without a member or with an amount; an expense without an amount, or
with minutes or a rate; a proceeding or an event of another practice, or a proceeding that is not the event's; in a
document's set, an entry of another practice, not billable, or on another live document; `take` together with
`entryIds`; a collection with neither a document nor a practice, or with both.

404 for an id or a code that is not there, in the trash, or of another register.

## 11. Tests

- **Online**: every route of §8 answers 404 on the online server; the online schema names none of the three tables;
  the online type check includes none of the new files.
- **Classes**: every field of the three tables has its class, and the ones of §2.1, §4.1 and §5.1 are what the
  fragment says.
- **Value and rounding**: a table of minutes and rates against the cents expected, the half cent included; a total is
  the sum of its entries' values, never the value of the summed minutes.
- **The rate**: an entry follows its member's rate until its document is issued, then no more; reopening keeps what
  was written.
- **A document's life**: each transition of §4.2, each refusal, the number never given twice, a proforma that becomes
  an invoice and back.
- **The totals**: each field of `Accounts` on a fixture built by hand, with an advance, a document paid in two, a
  document paid too much, an entry with no rate, a trashed draft, a trashed practice.
- **Scopes**: `mine` on each route, with two members.
- **A large register**: 1,100 practices with entries and documents, every list and every total answering.
- **The canary**: no amount, no description and no name in a refusal or on stderr.
- **The contract**: the serializers are held to these types at compile time, and a test holds the answers' keys at
  run time, as for B5.

## 12. What another answer of the owner would change

- **1 (b), a collection on the document**: no `WorkCollection`; `collectedOn` and `collectedCents` become fields the
  lawyer writes on an issued document; the collections' routes and `fee_document_draft` go; an advance is a document.
- **2 (b), two records**: `WorkFeeDocument` gains `proformaId`; `issuedCents` and `outstandingCents` skip a proforma an
  invoice points at; a collection on the proforma counts for the invoice.
- **3 (b), a rate per practice**: `WorkPractice.hourlyRateCents`; the applied rate is the entry's, else the
  practice's, else the member's; `PracticeAccounts.responsibleRateCents` becomes the practice's rate.

## 13. Pull requests

1. This contract. Docs only.
2. After the owner's answers, and after the subjects' pull request of the members spec (a recipient is a subject):
   the schema and its migration, entries and the member's rate, the hours.
3. Fee documents and collections, the totals, the practice's accounts and the two views.

Each with its tests, the classes, and a review; an attack review on the second, which is the first to store amounts.
