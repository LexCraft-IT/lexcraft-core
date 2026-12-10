# Work: document templates (B4), in the desktop app only

Status: contract, 10 December 2026, rewritten the same day on the owner's answers (G-722…G-725; §13). Docs only: the code
follows in small pull requests (§12). Tables, routes and answers come first, so that the web can build its screens on fake
data with the same shapes (`fakeWorkApi`). Local mode only; nothing changes online. It extends
`2026-12-07-work-documents-design.md` (the «documents spec»), `2026-12-03-work-soggetti-members-design.md` (the «members
spec») and `2026-11-28-work-three-levels-design.md` (the «Work spec»).

**In one sentence:** the lawyer writes a letter or an act once, in an editor inside the app, with fields such as «Nome del
cliente»; from a practice he picks it, and the app makes a Word document with the practice's data in place, kept among the
practice's documents.

The decisions it rests on:

- **G-722**: a template is written in an editor inside the app. LexCraft supplies some, and later the community improves them.
- **G-723**: a document is made even when data are missing, with the gaps in yellow and the list shown before.
- **G-724**: the first version already has a power of attorney, an engagement letter, a formal notice and a statement of
  defence, on the texts of mcp-legal-it.
- **G-725**: the signing lawyer's data are in each member's card and become fields; always in the encrypted part, with the
  practices.
- **G-621, G-644, G-665**: client data and client documents never leave the computer.
- **G-697, G-698, G-699**: documents live only in the app's encrypted store; a deletion for good starts from the trash.
- **G-638, G-639, G-641**: every field has a data class and a mirror rule.
- **G-715, G-716**: a connected AI application reads all of Work, and a document's content only through a tool of its own.
- **The granularity rule of 7 December**: the backend records typed events, with no name and no text of a client.
- **The release** (orchestrator, 10 December): B4 goes in if it is ready; the release does not wait for it.

## 1. What is in, and what is out

**In:** the editor; the firm's templates, their versions and their trash; four kinds of template that come with the app; the
firm's letterhead; the closed list of fields; questions a template asks when it is used; a check of what is missing, with a
preview; the Word document made from it; the export of a template with no client's and no firm's data.

**Out:** bringing a Word file in as a template (its text can be pasted into the editor); conditions, loops and calculations
in a template; PDF output (nothing on the computer converts Word to PDF faithfully: the lawyer exports it from Word); e-mail
and reminder texts; fee documents as files (G-687: fees are records); signatures and filing; making many documents at once;
text written by an AI; sharing templates with the community (§7.4 only makes it possible).

## 2. How it meets what the web already has

Nothing here changes what the pages of Work read or write, but for the member's card, which gains fields (§8).

- **«Modelli» already means something else.** Impostazioni → Work has «Modelli di compito» (`#work-modelli`,
  `WorkTemplatesPanel`, `/task-templates`). B4 takes none of those names: the table is `WorkDocumentTemplate`, the routes
  `/document-templates`, the types `DocumentTemplate…`, the screen «Modelli di documento», the anchor
  `#work-modelli-documento`.
- **The practice's «Documenti» tab** (lexcraft-web#118) is where «Nuovo da modello» goes, beside «Carica documenti».
- **Amounts** are whole cents in the contract and euros on the screen. In a document they are written out (§5.3).
- **Refusals** carry a whole Italian sentence in `detail`, and a stable `error` name where a page acts on it.
- **Parties** are ordered by the lawyer in the practice's page. That order is the one §5.2 follows.

## 3. Risks first

- **A wrong name in an act is the worst outcome.** A merge never guesses: it fills a field from one named place, or leaves it
  visibly empty (§6.2). When a practice has several clients, the answer says so. The proceeding and the event are the ones
  the lawyer chose, never «the next one».
- **A legal text that comes with the app is read as approved by LexCraft.** None is until the owner has read it: until then it
  says so in the list, in the preview and in the document itself (§7.2).
- **A date in a document is not a term.** No field gives a computed or «next» deadline: only the chosen event's own date.
- **Interest is not computed.** A template cannot calculate, and a wrong rate in a formal notice is worse than a gap: amounts
  of interest are asked of the lawyer.
- **A template may hold a client's data**, typed in it or pasted from an old act. So it is treated as a client's paper: in the
  encrypted database, never mirrored, never sent, never quoted in a log or a refusal, and checked before an export (§7.4).
- **Pasted text is not trusted.** The editor keeps only what its schema knows; the server checks the same schema again and
  refuses anything else. No HTML is ever stored.
- **A value is text, never markup.** A name with `<`, `&` or `{{` in it comes out as those characters.
- **Online**: every route answers 404 and the online schema names none of the tables, as for all of Work.

Writing templates in the app removes the largest risk of the earlier draft: no Word file from outside is opened, rewritten
or handed on, so there are no macros, remote templates or embedded objects to look for.

## 4. The editor

### 4.1 Which one

**Proposal: Tiptap 3** (on ProseMirror), with only the extensions named below. Measured on 10 December, bundled and minified,
React left out, with the same set of functions:

| | Compressed | Licence | Why, or why not |
| --- | --- | --- | --- |
| **Tiptap 3.35** | 130 KB | MIT | a document is a tree checked by a schema, and a field is a node of that tree; tables included |
| Lexical 0.54 | 160 KB | MIT | as capable; larger, and its document has no declared schema to check |
| `contenteditable` by hand | 0 | — | tables, undo and pasting from Word would all be ours to write and to keep right |
| An office suite in a frame | not measured | — | a second application to ship, for functions not asked |

It is loaded only when the editor opens. It is a new dependency of lexcraft-web, MIT, with no known vulnerability on that day.

### 4.2 What it does

- Paragraph styles, a closed list: **Testo**, **Titolo**, **Sottotitolo**, **Intestazione dell'atto** (centred, capitals),
  **Citazione** (indented), **Firma** (on the right). Bold, italic, underline. Alignment: left, centred, right, justified.
- Numbered and bulleted lists, up to three levels. Line breaks. A page break.
- **Simple tables**: rows and columns added and removed, a header row, equal widths. No merged cells, no table in a table.
- **Fields and questions**, inserted from a menu or by typing `{{`, shown as labels («Cliente: nome») that are moved and
  deleted whole.
- Undo, paste from Word or a page (only what is in this list is kept), and all of it from the keyboard.

### 4.3 What it will not do

Said on the screen too, in a line with a link to this list: fonts and sizes word by word, colours, pictures in the text,
footnotes, columns, text boxes, merged cells, a table of contents, cross-references, tracked changes, comments, page numbers
other than the letterhead's, and a faithful view of the pages. Who needs one of these finishes the document in Word: it is an
ordinary `.docx`.

### 4.4 The letterhead

One for the firm, in Impostazioni → Work. A logo (PNG or JPEG, at most 1 MB, placed left, centre or right), up to six lines
above and four below, page numbers or none, the font (Times New Roman, Garamond, Georgia, Arial, Calibri: named in the file,
not shipped), the text size (10 to 14), the line spacing and the margins. A template says whether it uses it: a letter does, an
act for a court usually does not. The font, the size, the spacing and the margins hold for every document; until they are
set they are Times New Roman 12, one and a half lines, margins of 2.5 cm.

### 4.5 What is stored

The document's tree as JSON, under a schema of our own (`schemaVersion: 1`), the same in the editor and on the server:

```ts
type Mark = 'bold' | 'italic' | 'underline';
type Inline =
  | { type: 'text'; text: string; marks?: Mark[] }
  | { type: 'field'; name: TemplateFieldName; marks?: Mark[] }
  | { type: 'ask'; label: string; long?: boolean; marks?: Mark[] }
  | { type: 'break' };
type ParagraphStyle = 'text' | 'title' | 'subtitle' | 'heading' | 'quote' | 'signature';
type Align = 'left' | 'center' | 'right' | 'justify';
type Paragraph = { type: 'paragraph'; style: ParagraphStyle; align?: Align; content: Inline[] };
type List = { type: 'list'; ordered: boolean; items: Array<{ content: Array<Paragraph | List> }> };
type Table = { type: 'table'; headerRow: boolean; rows: Paragraph[][][] };
type TemplateBody = { schemaVersion: 1; content: Array<Paragraph | List | Table | { type: 'pageBreak' }> };
```

Bounds: 300 KB of JSON, 3,000 blocks, 20 columns, three levels of list, 500 fields, 50 questions. Past one: 422. It is our
schema and not the editor's own, so the editor can be changed without touching a stored template.

## 5. The fields

### 5.1 What a field is

- A **field** is a name of the list below. The list is closed and lives in the code.
- A **question** (`ask`) has a label of 1 to 80 characters («Somma richiesta»), which is what the page asks when the template is
  used. `long` gives it a box of several lines. The same label written twice is asked once.

### 5.2 The list

| Field | Where it is read |
| --- | --- |
| `studio.nome` | the firm's name |
| `avvocato.nome`, `.email`, `.pec`, `.telefono`, `.indirizzo`, `.codice_fiscale`, `.partita_iva`, `.foro` | the card of the practice's responsible member (§8) |
| `pratica.codice`, `pratica.titolo` | the practice's code; its dossier's name |
| `cliente.nome`, `.codice_fiscale`, `.partita_iva`, `.indirizzo`, `.telefono`, `.email`, `.pec` | the first live party with the role `client` |
| `clienti.nomi` | all of them, in order: «A, B e C» |
| `controparte.` and the same seven | the first live party with the role `counterparty` |
| `controparti.nomi` | all of them |
| `avvocato_controparte.nome`, `.indirizzo`, `.email`, `.pec` | the first with the role `counterparty_lawyer` |
| `giudice.nome`, `ctu.nome` | the first with the role `judge`, `expert` |
| `procedimento.tipo`, `.rito`, `.grado`, `.ufficio`, `.sezione`, `.ruolo_generale`, `.provvedimento`, `.oggetto`, `.valore`, `.ruolo_cliente` | the proceeding chosen |
| `evento.titolo`, `.data`, `.ora` | the event chosen |
| `oggi` | the day the document is made, in Rome |

- **Which lawyer signs.** The practice's responsible member, unless the request names another member of the firm (`signer`).
- **Which parties count.** With a proceeding chosen: its own parties first, then those of the whole practice. Without one:
  those of the whole practice only. In the order the lawyer gave them. A trashed party is never read.
- **With one proceeding in the practice and none chosen**, the page proposes it; the server does not choose.
- An event brings its proceeding, as in B2.
- A client's place and date of birth are not in the address book: a template asks them.
- Notes, outcomes, the diary, quotes, rates and fees are not in the list: they are the firm's own, and a template would be an
  easy way to send them to the other side by mistake.

### 5.3 How a value is written

A day: «10 dicembre 2026». A time: «9:30». An amount: «€ 1.234,56»; an indeterminable value: «indeterminabile». A value
with line breaks (an address) keeps them. A value takes the bold, the italic and the underline of its field.

## 6. Using a template

### 6.1 The steps

1. In the practice, «Documenti» → «Nuovo da modello»: the template, and if it applies the proceeding or the event.
2. `POST /document-templates/:id/preview`: what each field will say, what is missing, what is to be asked, and the document as
   text. Nothing is written.
3. The lawyer answers the questions and goes on. What is missing he completes in the practice (and previews again) or leaves.
4. `POST /documents/from-template`: the document, version 1, a `.docx` among the practice's documents. From there on it is a
   document of B2 like any other: opened in Word, taken back as a new version, moved, trashed.

The document is a copy. A later change to the template, or to the practice, never touches it.

### 6.2 What is missing is seen (G-723)

A field with no value is written in the document as `[manca: codice fiscale del cliente]`, highlighted in yellow; an unanswered
question as `[manca: Somma richiesta]`. Never an empty space: an empty space is found by the judge. Missing data do not stop the
document, and the list of them comes before it, in the preview.

### 6.3 Its name and its folder

The name proposed is the template's, the practice's code and `.docx` («Diffida di pagamento P-012.docx»): no client's name
unless the lawyer writes it. The folder is the template's own; empty: «Da smistare». Both can be changed in the request.

### 6.4 How the Word file is made

On the local server, from the tree of §4.5, with code of ours and the zip library already there: the text, the styles, the
numbering, the letterhead's header and footer, the logo. No Word, no LibreOffice, no Python, no network, no new library. The
paragraph styles are real Word styles, so the lawyer can change them all at once. Every file made is read back with B2's own
Word check before it is stored; one that does not pass is not stored.

## 7. The templates that come with the app (G-724)

### 7.1 Where they live

In the code, as trees of §4.5, read-only. In the list they stand beside the firm's, marked «LexCraft». «Copia e modifica»
makes one of the firm's from it; the original changes only with a new version of the app, and a copy never does.

### 7.2 «Da approvare»

Each carries `approvedOn`, empty until the owner has read its text. While it is empty: the list and the preview say «Da approvare:
non ancora riletto da un avvocato di LexCraft», and the document made from it opens with the same words, highlighted. The
words go when the date is written in the code, in a pull request that names the decision.

### 7.3 What they say, and where it comes from

Source: mcp-legal-it 2.17.1 (commit `889fdc09`), licence Apache-2.0: the text composed by the named tool, with its variables
turned into fields and questions. Each file names the tool, the commit, the licence and what was changed, and the licence's
text goes with them (Apache-2.0, section 4). The norms were read on Normattiva, in the text in force on 10 December 2026.

| Template | Source | Norms read |
| --- | --- | --- |
| **Procura alle liti, per ogni stato e grado** | `procura_alle_liti`, type `generale` | artt. 83 and 84 c.p.c.; art. 3(4)(c) and art. 17 D.Lgs. 231/2007; artt. 6(1)(b) and 9(2)(f) GDPR |
| **Procura alle liti, per un solo giudizio** | the same tool, type `speciale` | the same |
| **Diffida di pagamento** | `sollecito_pagamento`, to which the catalogue's `sollecito_formale_mora` leads | art. 1219 c.c.; artt. 1–6 D.Lgs. 231/2002; art. 1284 c.c. |
| **Lettera di incarico** | **none: to be written** (below) | art. 13 L. 247/2012; art. 4(3) D.Lgs. 28/2010; art. 2(7) D.L. 132/2014 |
| **Comparsa di costituzione e risposta** | **none: to be written** (below) | artt. 167, 166, 125, 38, 269 and 83 c.p.c. |

What the reading found, for the owner to decide when he reads the texts:

- **The engagement letter has no text in the source.** The catalogue's `procura_incarico_professionale` sends to
  `procura_alle_liti` with the type `incarico_professionale`, which the tool does not know: it answers with the ordinary power of
  attorney. So the letter is built as the statement of defence is, on what the law asks and nothing more: the parties and the
  matter; the complexity and the foreseeable charges; the expected cost divided into charges, expenses (flat-rate ones included)
  and fee, in writing (art. 13(5)); the fee agreed (art. 13(2)); the written information on mediation, which the client
  signs and which must be attached to the act that opens the case (art. 4(3)); the information on assisted negotiation (art.
  2(7)); the signatures. Every choice of merit is a question to the lawyer.
- **The statement of defence** has the parts art. 167 names, each a heading with a question under it: the party's particulars and
  tax code; the position on each fact the claimant states; the defences; the objections of procedure and merit that the court
  cannot raise of its own motion, and any counterclaim, under a line that recalls they are lost if not raised here; the
  objection of jurisdiction, with the court held competent (art. 38); the call of a third party, with the request to move the
  hearing (art. 269); the evidence and the documents; the conclusions; the signature with the lawyer's tax code (art. 125). It
  computes no term: art. 166 gives seventy days before the hearing, and Work's own terms are the place for that.
- **«Generale» is the tool's word, not the code's.** A general power of attorney needs a public deed or an authenticated private
  one (art. 83(2)); the one at the foot of an act, certified by the lawyer, is special (art. 83(3)), and counts for one degree
  unless it says otherwise (art. 83(4)). So the two templates are named for what they cover.
- **The formal notice fits business debts only.** The tool's letter claims interest at the rate of D.Lgs. 231/2002 and the flat
  40 euros of its art. 6: both are due between businesses (professionals
  included) or from a public administration (art. 2), not from a consumer. Two
  versions are shipped: «tra imprese», as composed; and one for any other debtor, without those two claims. The amounts of
  interest are questions (§3). The tool's letter is signed by the creditor: kept so.

### 7.4 Towards the community

Sharing is a later step with its own design. What B4 owes it is an export that carries nothing of a client or of the firm:
`GET /document-templates/:id/export` answers a file with the name, the description and the tree, and never the letterhead, the
folder, a member, an id or a date. Before answering, the server looks in all its text for what this computer knows: the names,
tax codes, VAT numbers, addresses, phones, e-mails and PECs of the address book, of the members and of the firm, and anything
shaped like a tax code, a VAT number, an IBAN or an e-mail. If it finds any, it refuses and says where. A name this computer
does not know cannot be found this way: the page shows the whole text and asks the lawyer to read it before saving the file.

## 8. The member's card (G-725)

`WorkMember` gains seven optional fields: `taxCode`, `vatNumber`, `pec`, `phone`, `address`, `bar` (the Foro) and `title`
(«Avv.», «Prof. Avv.», written before the name in a document; empty: the name alone). Class `personal`, mirror `never`, as the
member's name: they are in the encrypted database only, and no route online knows them. `GET /members` answers them and
`PATCH /members/:id` takes them, with the checks of the address book (tax code, VAT number, e-mail). The change log says which
changed, with the rules the member's other fields have. A connected AI application, which reads the members (G-715), reads these
too.

## 9. The tables

Three tables in the local fragment, firm-wide as the lists and the task templates (not per register), the member's columns, and
three columns on B2's versions. One migration. Everything is in the encrypted database, with the practices: there is no
second store, so no sweep and nothing more for a backup to take.

**`WorkDocumentTemplate`**

| Field | Type | Class; mirror |
| --- | --- | --- |
| `id` | uuid | non-personal; yes |
| `name` | text, 1 to 120 | pseudonymisable; pseudonymise |
| `description` | text?, ≤ 300 | pseudonymisable; pseudonymise |
| `folder` | text, ≤ 200, as a document's | pseudonymisable; pseudonymise |
| `letterhead` | bool | non-personal; yes |
| `copiedFrom` | the key of the app's template it was copied from? | non-personal; yes |
| `version`, `createdAt`, `updatedAt`, `deletedAt` | | as every Work row |

**`WorkDocumentTemplateVersion`**, written once

| Field | Type | Class; mirror |
| --- | --- | --- |
| `id`, `templateId` | uuid | non-personal; yes |
| `number` | int, from 1, never given twice | non-personal; yes |
| `body` | the tree of §4.5 | personal; never |
| `memberId` | uuid?, who wrote it | personal; never |
| `version`, `createdAt`, `updatedAt` | | as every Work row |

A save that changes the text makes a version; the last fifty are kept.

**`WorkLetterhead`**, one row: `above`, `below` (lines, each with its alignment), `logo` (bytes), `logoType`, `logoPlace`: personal,
never. `pageNumbers`, `font`, `size`, `spacing`, `margins`, `version`: non-personal, yes.

**On `WorkDocumentVersion`**: `templateId?`, `templateKey?` (one of the app's) and `templateNumber?` (non-personal; yes): which
template, and which version of it, a file was made from. Plain columns, not a relation, which would make SQLite rebuild the
table that holds every file's key; the service empties them when the template is deleted for good.

The answers to a template's questions are stored nowhere but in the document. The change log says that a template was added,
changed, trashed or deleted, and that a document was made in a practice; never a name, a question or a value.

## 10. The routes

Under `/api/work`, with the rules of the members spec, §6: local mode only, zod, a `version` on every write, a uuid guard. An
app's template has a key in place of a uuid (`lexcraft.procura-giudizio`) and takes only `GET`, `copy` and `preview`.

| Area | Routes |
| --- | --- |
| Templates | `GET /document-templates` (`trashed`), the app's first, then by name, all of them.<br>`POST /document-templates`: `name`, `description`, `folder`, `letterhead`, `body`: 201.<br>`GET /document-templates/:id` (`?number=`). `PATCH /document-templates/:id`, the same fields.<br>`POST /document-templates/:id/copy`: `name`: 201.<br>`DELETE /document-templates/:id?version=`: to the trash. `POST /document-templates/:id/restore`.<br>`DELETE /document-templates/:id/permanent?version=`: from the trash only. 204 |
| The list | `GET /document-templates/fields`: every field with its Italian label |
| Letterhead | `GET /letterhead`. `PUT /letterhead`: all its fields; `version` 0 until the first save.<br>`GET /letterhead/logo`: a download, with B2's headers. `PUT /letterhead/logo?version=` (multipart: `file`). `DELETE /letterhead/logo?version=` |
| Using it | `POST /document-templates/:id/preview`. Writes nothing; a `POST` because a question's answer never travels in an address.<br>`POST /documents/from-template`: 201 |
| Export | `GET /document-templates/:id/export` (§7.4) |

| Screen | Calls |
| --- | --- |
| Impostazioni → Work → «Modelli di documento» | the list, the editor, copy, the trash, the letterhead, the export |
| Impostazioni → Work → «Studio e persone» | the member's new fields |
| Practice → «Documenti» → «Nuovo da modello» | the list, the preview, `POST /documents/from-template` |

**AI applications.** The channel's list of routes is closed and B4 does not touch it: a connected application reaches no
template until the local MCP line adds the tools in its own design (G-715, G-716, G-719).

### 10.1 The types, as the routes answer them

`Day`, `MemberRef` and `DocumentDetail` are those of `src/work/contract.ts`; `TemplateBody` is §4.5's.

```ts
type TemplateFieldName = string; // a name of §5.2; `GET …/fields` answers `{ fields: TemplateFieldInfo[] }`
interface TemplateFieldInfo { name: TemplateFieldName; label: string; group: string }

interface DocumentTemplate {
  /** A uuid, or the key of one of the app's. */
  id: string;
  origin: 'lexcraft' | 'firm';
  version: number;
  name: string;
  description: string | null;
  /** Where its documents go; empty: «Da smistare». */
  folder: string;
  letterhead: boolean;
  currentVersion: number;
  fields: TemplateFieldName[];
  asks: Array<{ label: string; long: boolean }>;
  /** The app's only: the day the owner approved its text; null: «Da approvare». Always null for the firm's. */
  approvedOn: Day | null;
  copiedFrom: string | null;
  updatedAt: string;
  deletedAt: string | null;
}
/** `GET /document-templates/:id`, and the answer of every write. The newest version first. */
interface DocumentTemplateDetail extends DocumentTemplate {
  body: TemplateBody;
  versions: Array<{ number: number; addedBy: MemberRef | null; createdAt: string }>;
  /** The app's only: the source, its licence and the norms its text rests on. */
  source: { text: string; licence: string | null; norms: string[] } | null;
}
interface DocumentTemplateList { templates: DocumentTemplate[] }

/** The body of the preview. */
interface TemplateUse {
  practice: string;
  proceeding?: string | null;
  event?: string | null;
  /** A member's id; left out: the practice's responsible. */
  signer?: string | null;
  /** By the question's label; one left out, or empty, is missing. Each up to 4,000 characters. */
  answers?: Array<{ ask: string; value: string }>;
}
interface TemplatePreview {
  /** The template's version the preview was made with. */
  number: number;
  fields: Array<{ name: TemplateFieldName; label: string; value: string | null }>;
  asks: Array<{ ask: string; value: string | null }>;
  /** Over one, the page says which was taken. */
  clients: number;
  counterparties: number;
  proposedName: string;
  folder: string;
  /** The tree with the values in place: the page draws it, and marks what is missing. */
  body: TemplateBody;
}

/** `POST /documents/from-template`. */
interface DocumentFromTemplateInput extends TemplateUse {
  template: string;
  /** The `number` the preview answered; the template changed since: 409. */
  number: number;
  name?: string;
  folder?: string;
  date?: Day;
}
interface DocumentFromTemplate {
  document: DocumentDetail;
  missing: { fields: TemplateFieldName[]; asks: string[] };
}
```

In the preview's `body` a value is a `text` node, and what is missing stays a `field` or an `ask`. `DocumentVersion` of B2 gains
`template: { id: string; name: string; number: number } | null`, an addition.

### 10.2 Refusals

| Status, `error` | When |
| --- | --- |
| 422 `template_too_large` | a bound of §4.5 |
| 409 `template_changed` | the template has a newer version than the one previewed |
| 409 `template_live` | a deletion for good of a template that is not in the trash |
| 409 `template_builtin` | a change of one of the app's: copy it first |
| 409 `template_names_people` | an export of a template whose text holds known data; `places` says where, by block |
| 409 `version_conflict` | as everywhere in Work |
| 503 `document_store_unavailable` | the document cannot be stored; nothing was written |

400 for a tree outside the schema, for a proceeding or an event of another practice, and for an answer to a question the template
does not ask. 404 for an id or a code that is missing, in the trash or of another register. No refusal repeats a name, a
question or a value.

## 11. The events

In `WorkActivity`, through `src/work/activity.ts` (strict schemas of counts, codes and closed values). They stay on the
computer, as the others do; sharing them is a separate decision of both owners.

| Type | What it holds |
| --- | --- |
| `template_saved` | new, copied (and of which of the app's) or a new version; outcome; blocks, tables, lists, questions; the list's fields it uses; with a letterhead or not |
| `template_previewed` | which of the app's, or «of the firm»; whether a proceeding, an event and a signer were chosen, and the event's type; for each field of the list: filled or missing; how many questions answered and not; how many clients and counterparties; milliseconds |
| `document_generated` | the same, and: outcome; whether the name and the folder proposed were changed |
| `template_removed` | trashed, restored or deleted for good |
| `template_exported` | done or refused; how many places were found, by kind |
| `letterhead_saved` | with a logo or not; lines above and below; font, size |

A field's name and an app's template come from our closed lists, so they say nothing about anybody. A question is words the
lawyer wrote: it is counted, never recorded. A template, which has no register, uses the session's main one.

## 12. Tests and pull requests

Tests, beyond those every block of Work has (online 404, classes, another account, stable refusals, the change log):

- every field of the list, filled and missing; several clients; a proceeding's party before the practice's; a trashed party; a
  signer other than the responsible;
- every node and mark of §4.5 in the Word file; values with `<`, `&`, `{{`, line breaks, control characters, right-to-left marks;
- a tree outside the schema, past each bound, deeply nested: refused, with nothing kept;
- the Word files opened by hand in Word and in LibreOffice, with and without the letterhead, before the pull request;
- the app's templates: only fields of the list, a source and a licence, the «Da approvare» words in the document until approved;
- the export: each kind of known datum found, in a text, a question and a table; none of the firm's data in the file;
- **the canary**: a client's name, an answer, a question and a template's name are in no event, no log line, no refusal.

Pull requests:

1. This contract.
2. Core: the member's fields.
3. Core: the tables, the tree's schema, the templates' routes, the letterhead.
4. Core: the merge, the Word file, the preview, `from-template`, the events. Attack review.
5. Core: the app's templates, with their sources; the export.
6. Web, «base da rifinire (Luca)»: the editor and «Modelli di documento»; then «Nuovo da modello» and the member's card.

## 13. The owner's answers, 10 December 2026

| | Question | Answer, in his words |
| --- | --- | --- |
| G-722 | Where is a template written? | «Con un editor dentro l'app». Note: «Poi forniamo noi dei modelli, e la community li migliora!» |
| G-723 | Is the document made with data missing? | Yes: with the gaps highlighted, and the list before |
| G-724 | Does the app come with templates? | «Subito anche procura, lettera di incarico, diffida e comparsa di costituzione». Note: «usiamo i modelli di mcp-legal-it» |
| G-725 | Where are the signing lawyer's data? | «Nella scheda di ogni membro dello studio, e diventano campi». Note: always in the encrypted part, with the practices |

Left for him, when he reads the texts in the trial version: to approve each template (§7.2), with the four remarks of §7.3 in
front of him. Nothing of them stops the code.
