# Work: document templates (B4), in the desktop app only

Status: contract, 10 December 2026, with five questions still open for the owner (§13), each with a proposal. The text
below is written on the proposals. Docs only: no code before the answers. Tables, routes and answers come first, so that
the web can build its screens on fake data with the same shapes (`fakeWorkApi`). Local mode only; nothing changes online.
It extends `2026-12-07-work-documents-design.md` (the «documents spec»), `2026-12-03-work-soggetti-members-design.md`
(the «members spec») and `2026-11-28-work-three-levels-design.md` (the «Work spec»).

**In one sentence:** the lawyer writes a letter or an act once, in Word, with fields such as `{{cliente.nome}}`; from a
practice he picks it, and the app makes a Word document with the practice's data in place, kept among the practice's
documents.

The decisions it rests on:

- **G-663**: B4 is the last of the gestionale's backend blocks, after the documents (B2, merged).
- **G-621, G-644, G-665**: client data and client documents never leave the computer.
- **G-697, G-698, G-699**: files live only in the app's encrypted store; a deletion for good starts from the trash.
- **G-638, G-639, G-641**: every field has a data class and a mirror rule.
- **G-715, G-716**: a connected AI application reads all of Work, and a document's content only through a tool of its own.
- **The granularity rule of 7 December**: the backend records typed events, with no name and no text of a client.

## 1. What is in, and what is out

**In:** the firm's templates (Word files with fields), their versions and their trash; the closed list of fields; questions
a template asks when it is used; a check of what is missing, with a preview; the document made from it.

**Out:** an editor inside the app; conditions, loops and calculations in a template; PDF output (nothing on the computer
converts Word to PDF faithfully: the lawyer exports it from Word); e-mail and reminder texts; fee documents as files (G-687:
fees are records); signatures and filing; making many documents at once; text written by an AI.

## 2. How it meets what the web already has

Read on lexcraft-web's `develop` after #79…#92. Nothing here changes what those pages read or write.

- **«Modelli» already means something else.** Impostazioni → Work has «Modelli di compito» (`#work-modelli`,
  `WorkTemplatesPanel`, `WorkTaskTemplate`, `/task-templates`). B4 takes none of those names: the table is
  `WorkDocumentTemplate`, the routes `/document-templates`, the types `DocumentTemplate…`, and the screen's label
  «Modelli di documento», as in the v4.1 prototype. An anchor of its own is proposed: `#work-modelli-documento`.
- **The practice's page has no «Documenti» tab yet** (`WORK_SECTIONS`: quadro, procedimenti, diario, parti, tempo,
  addebiti). The prototype puts «Nuovo da modello» in it, beside «Importa». So the tab of B2 comes first, or with it.
- **Amounts** are whole cents in the contract and euros on the screen (#87). In a document they are written out (§4.3).
- **Refusals are shown in the server's own words** (#82, #83, #91): every `detail` below is a whole Italian sentence, and
  every refusal a page acts on has a stable `error` name.
- **Parties** are ordered by the lawyer in the practice's page (#84). That order is the one §4.2 follows.
- **Member, firm and address book** have what #80 and #84 show: the firm has a name and nothing else; a member has a name, an
  e-mail, a role and a rate. No letterhead, no tax code, no PEC, no bar of registration (question 4).

## 3. Risks first

- **A wrong name in an act is the worst outcome.** A merge never guesses: it fills a field from one named place, or leaves it
  visibly empty (§5.2). When a practice has several clients, the answer says so. The proceeding and the event are the ones
  the lawyer chose, never «the next one».
- **A date in a document is not a term.** No field gives a computed or «next» deadline: only the chosen event's own date. A
  template is no place to learn a term from.
- **A template may hold a client's data**, because it is often an old act with the names taken out, or almost. So its file is
  treated as a client's paper: encrypted in a store, never mirrored, never sent, never quoted in a log or a refusal.
- **A template is a file nobody vetted.** It may come from a colleague or from the internet. The app never runs it; Word will
  open what is made from it. So the parts that let a Word file act on its own are refused at import (§6.2).
- **A value is text, never markup.** A name with `<`, `&` or `{{` in it comes out as those characters: values are escaped, and
  the text they bring is not read again for fields.
- **The legal text is the lawyer's.** LexCraft answers for no clause of a template. What LexCraft would ship is question 3.
- **Online**: every route answers 404 and the online schema names neither table, as for all of Work.

## 4. The fields

### 4.1 How a field is written

- `{{cliente.nome}}`: two braces, a name of the list below, two braces. Spaces inside and upper case are accepted.
- `{{chiedi: Somma richiesta}}`: a question. The text after the colon (1 to 80 characters) is what the page asks when the
  template is used. The same question written twice is asked once.
- A field lies inside one paragraph. It may be in the body, a table, a header, a footer, a note or a text box.
- The list is closed and lives in the code. A name that is not in it is not an error: the import lists it, so a typing slip is
  seen at once, and in a document it stays as it was written, marked as missing.

### 4.2 The list

| Field | Where it is read |
| --- | --- |
| `studio.nome` | the firm's name |
| `avvocato.nome`, `avvocato.email` | the practice's responsible member |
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

- **Which parties count.** With a proceeding chosen: its own parties first, then those of the whole practice. Without one:
  those of the whole practice only. In the order the lawyer gave them. A trashed party is never read.
- **With one proceeding in the practice and none chosen**, the page proposes it; the server does not choose.
- An event brings its proceeding, as in B2.
- Notes, outcomes, the diary, quotes, rates and fees are not in the list: they are the firm's own, and a template would be an
  easy way to send them to the other side by mistake.

### 4.3 How a value is written

A day: «10 dicembre 2026». A time: «9:30». An amount: «€ 1.234,56»; an indeterminable value: «indeterminabile». A value
with line breaks (an address) keeps them. A value takes the look (font, size, bold) of the field's first character.

## 5. Using a template

### 5.1 The steps

1. In the practice, «Nuovo da modello»: the template, and if it applies the proceeding or the event.
2. `POST /document-templates/:id/preview`: what each field will say, what is missing, what is to be asked, and the document as
   it will look (the HTML of B2's Word preview). Nothing is written.
3. The lawyer answers the questions and goes on. What is missing he completes in the practice (and previews again) or leaves.
4. `POST /documents/from-template`: the document, version 1, a `.docx` among the practice's documents. From there on it is a
   document of B2 like any other: opened in Word, taken back as a new version, moved, trashed.

The document is a copy. A later change to the template, or to the practice, never touches it.

### 5.2 What is missing is seen

A field with no value is written in the document as `[manca: cliente.codice_fiscale]`, highlighted in yellow; an unanswered
question as `[manca: Somma richiesta]`; a name that is not in the list as it was written, highlighted. Never an empty space: an
empty space is found by the judge. Missing data do not stop the document (question 2).

### 5.3 Its name and its folder

The name proposed is the template's, the practice's code and `.docx` («Diffida di pagamento P-012.docx»): no client's name
unless the lawyer writes it. The folder is the template's own; empty: «Da smistare». Both can be changed in the request.

## 6. The files

### 6.1 Where they are

- A folder of their own in the app's data folder, `work-templates/`: one encrypted file per version, named by its id, exactly
  as B2's store (AES-256-GCM, a key per file, wrapped). Not in `work-files/`, whose sweep removes every file that no document's
  version names. The templates' folder has the same sweep, on its own table.
- A backup must take `work-templates/` with the database, as it must take `work-files/`.
- At most 10 MB per template. No ceiling on how many.

### 6.2 What is accepted

Word files with no macros: `.docx`, and `.dotx` (kept as `.docx`). Judged by the content, never by the name.

Refused at import, with a sentence that says why: macros; a template or a sub-document attached from an address or a path; an
embedded program or object; a field of Word that runs a command or reads another file (`DDE`, `DDEAUTO`, `INCLUDETEXT`,
`INCLUDEPICTURE`, `LINK`); a picture loaded from an address. An ordinary link stays.

Bounds: 2,000 parts in the package, 50 MB for each part read once opened, 100 MB in all, 10 seconds, 500 fields, 50 questions.

### 6.3 How the document is made

- On the local server, by code of ours on two pieces already there (the zip library of the Excel export, a linear XML reader
  as the Word preview's). No Word, no LibreOffice, no Python, no network, no new library.
- Only the text parts that hold a field are rewritten, and in them only the field's own characters. Every other part is copied
  byte for byte, so letterhead, styles, numbering and pictures come out as they went in.
- Word often cuts a word into pieces («{{cli» «ente.nome}}») when it is corrected. A field is found across its pieces.
- Text under a tracked deletion is not read.
- Every document made is read back with B2's own Word check before it is stored; one that does not pass is not stored.

## 7. The tables

Two tables in the local fragment, firm-wide as the lists and the task templates (not per register), and two columns on B2's
versions. One migration; nothing is rebuilt.

**`WorkDocumentTemplate`**

| Field | Type | Class; mirror |
| --- | --- | --- |
| `id` | uuid | non-personal; yes |
| `name` | text, 1 to 120 | pseudonymisable; pseudonymise |
| `description` | text?, ≤ 300 | pseudonymisable; pseudonymise |
| `folder` | text, ≤ 200, as a document's | pseudonymisable; pseudonymise |
| `version`, `createdAt`, `updatedAt`, `deletedAt` | | as every Work row |

**`WorkDocumentTemplateVersion`**, written once

| Field | Type | Class; mirror |
| --- | --- | --- |
| `id` (the file's name in the store), `templateId` | uuid | non-personal; yes |
| `number` | int, from 1, never given twice | non-personal; yes |
| `fileName` | text, 1 to 255 | pseudonymisable; pseudonymise |
| `size` | int | non-personal; yes |
| `sha256`, `wrappedKey` | | personal; never |
| `fields` | the list's names it uses | non-personal; yes |
| `asks`, `unknown` | its questions; the names not in the list | pseudonymisable; pseudonymise |
| `memberId` | uuid?, who brought it | personal; never |
| `version`, `createdAt`, `updatedAt` | | as every Work row |

**On `WorkDocumentVersion`**: `templateId?` and `templateNumber?` (non-personal; yes): which template, and which version of it,
a file was made from. Emptied when the template is deleted for good.

The answers to a template's questions are stored nowhere but in the document.

The change log says that a template was added, changed, trashed or deleted, and that a document was made in a practice; never
a name, a question or a value (the rule of B2's documents).

## 8. The routes

Under `/api/work`, with the rules of the members spec, §6: local mode only, zod, a `version` on every write, a uuid guard.

| Area | Routes |
| --- | --- |
| Templates | `GET /document-templates` (`trashed`), by name, all of them.<br>`POST /document-templates` (multipart: `file`, `name`, `description`, `folder`): 201.<br>`GET /document-templates/:id`. `PATCH /document-templates/:id`: `name`, `description`, `folder`.<br>`DELETE /document-templates/:id?version=`: to the trash. `POST /document-templates/:id/restore`.<br>`DELETE /document-templates/:id/permanent?version=`: from the trash only. 204 |
| Its file | `POST /document-templates/:id/versions` (multipart: `file`, `version`): 201.<br>`GET /document-templates/:id/content` (`?number=`): always a download, with B2's headers |
| The list | `GET /document-templates/fields`: every field with its Italian description, for the page «I campi che puoi usare» |
| Using it | `POST /document-templates/:id/preview`. Writes nothing; a `POST` because a question's answer never travels in an address.<br>`POST /documents/from-template`: 201 |

| Screen | Calls |
| --- | --- |
| Impostazioni → Work → «Modelli di documento» | the list, add, change, a new version, the trash, the fields |
| Practice → «Documenti» → «Nuovo da modello» | the list, the preview, `POST /documents/from-template` |
| An event's page, «Nuovo da modello» | the same, with the event chosen |

**AI applications.** The channel's list of routes is closed and B4 does not touch it: a connected application reaches no
template until the local MCP line adds the tools in its own design (G-715, G-716, G-719).

## 9. The types, as the routes answer them

`Day`, `CodeRef`, `MemberRef` and `DocumentDetail` are those of `src/work/contract.ts`.

```ts
/** A name of §4.2; `GET /document-templates/fields` answers `{ fields: TemplateFieldInfo[] }`. */
type TemplateFieldName = string;
interface TemplateFieldInfo { name: TemplateFieldName; label: string; group: string }

interface DocumentTemplate {
  id: string;
  version: number;
  name: string;
  description: string | null;
  /** Where its documents go; empty: «Da smistare». */
  folder: string;
  /** The current version of its file. */
  currentVersion: number;
  fileName: string;
  size: number;
  /** False when its file is not in the store: listed, and not usable. */
  hasFile: boolean;
  fields: TemplateFieldName[];
  asks: string[];
  /** Names in braces that are not in the list: a typing slip, most often. */
  unknown: string[];
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}
interface DocumentTemplateVersion { number: number; fileName: string; size: number; addedBy: MemberRef | null; createdAt: string }
/** `GET /document-templates/:id`, and the answer of every write. The newest version first. */
interface DocumentTemplateDetail extends DocumentTemplate { versions: DocumentTemplateVersion[] }
/** `GET /document-templates`. */
interface DocumentTemplateList { templates: DocumentTemplate[] }

/** The body of the preview. */
interface TemplateUse {
  /** A practice's code. */
  practice: string;
  proceeding?: string | null;
  event?: string | null;
  /** By the question's own words; one left out, or empty, is missing. Each up to 4,000 characters. */
  answers?: Array<{ ask: string; value: string }>;
}
interface TemplatePreview {
  /** The template's version the preview was made with. */
  number: number;
  fields: Array<{ name: TemplateFieldName; value: string | null }>;
  asks: Array<{ ask: string; value: string | null }>;
  unknown: string[];
  /** How many clients and counterparties there are to choose from: over one, the page says which was taken. */
  clients: number;
  counterparties: number;
  proposedName: string;
  folder: string;
  /** The document as it would be, from B2's Word preview; null when it is too large to draw. */
  html: string | null;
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
  /** What was left marked in the document, as the preview names it. */
  missing: { fields: TemplateFieldName[]; asks: string[]; unknown: string[] };
}
```

`DocumentVersion` of B2 gains `template: { id: string; name: string; number: number } | null`. It is an addition: a page that
does not read it is not affected.

## 10. Refusals

| Status, `error` | When |
| --- | --- |
| 413 `template_too_large` | a file over 10 MB |
| 422 `template_not_word` | not a Word file, or a broken one |
| 422 `template_unsafe` | something of §6.2; the sentence says what |
| 422 `template_too_complex` | a bound of §6.2 |
| 409 `template_changed` | the template has a newer version than the one previewed |
| 409 `template_live` | a deletion for good of a template that is not in the trash |
| 409 `version_conflict` | as everywhere in Work |
| 503 `document_store_unavailable` | the store cannot be written or read; nothing was written |

400 for a proceeding or an event of another practice, and for an answer to a question the template does not ask. 404 for an id
or a code that is missing, in the trash or of another register. No refusal repeats a name, a question or a value.

## 11. The events

In `WorkActivity`, through `src/work/activity.ts` (strict schemas of counts, codes and closed values). They stay on the
computer, as the others do; sharing them is a separate decision of both owners.

| Type | What it holds |
| --- | --- |
| `template_imported` | first or new version; outcome (stored, or the refusal's name); size; the list's fields it uses; how many questions; how many unknown names; milliseconds |
| `template_previewed` | the template's id and version; whether a proceeding and an event were chosen, and the event's type; for each field of the list: filled or missing; how many questions answered and not; how many unknown names; how many clients and counterparties; milliseconds |
| `document_generated` | the same, and: outcome; whether the name and the folder proposed were changed |
| `template_removed` | trashed, restored or deleted for good |

A field's name comes from our closed list, so it says nothing about anybody. A question and an unknown name are words the lawyer
wrote: they are counted, never recorded. `WorkActivity` hangs on a register: a template, which has none, uses the session's main
one.

## 12. Tests and pull requests

Tests, beyond those every block of Work has (online 404, classes, another account, stable refusals, the change log):

- every field of the list, filled and missing; several clients; a proceeding's party before the practice's; a trashed party;
- a field cut in pieces, in a table, a header, a footer, a note, a text box, under a tracked deletion, across two paragraphs;
- values with `<`, `&`, `{{`, line breaks, control characters, right-to-left marks;
- each thing refused in §6.2, a zip bomb, a deep nesting, a slow file: refused within the bounds, with nothing kept;
- the parts with no field equal byte for byte; the document opened by hand in Word and in LibreOffice before the pull request;
- **the canary**: a client's name, an answer, a question and a template's name are in no event, no log line, no refusal.

Pull requests: (1) this contract; (2) the tables, the store, import with its checks, the list, versions, the trash; (3) the
merge, the preview, the document, the events. An attack review on (2) and on (3): the first reads a file nobody vetted, the
second writes one that Word opens.

## 13. Questions for the owner

1. **Where is a template written?** *Proposal: in Word*, with the fields in double braces, and then brought into the app. The
   letterhead and the styles are the firm's own, and there is nothing new to learn. The other way, an editor inside the app,
   is a project of its own and would look worse than Word.
2. **If a datum is missing, is the document made all the same?** *Proposal: yes*, with the gap written out and highlighted in
   yellow, after a preview that lists what is missing. The other way, refusing until everything is there, stops the lawyer for a
   tax code he will have tomorrow.
3. **Does the app come with templates of its own?** *Proposal: in the first version, one only*, an example letter with no legal
   content that shows every field. The prototype's four (procura alle liti, lettera di incarico, diffida di pagamento, comparsa
   di costituzione) come later, each after the owner has read and approved its text and its norms. The catalogue of 100 acts
   in mcp-legal-it is no shortcut: it says what each act must hold and its norms, not its text. Some acts are composed by its
   own tools; for 34 it points to texts that the pinned release does not carry.
4. **The signing lawyer's data** (tax code, PEC, bar, the firm's address): today the app has none of them. *Proposal: they are
   written in the template*, once, by the firm. The other way is to add them to the members' card, and to the list of fields:
   worth it if several lawyers of the firm sign with the same templates.
5. **Is B4 in the app's first release**, the Work-only one? *Proposal: it goes in if it is ready, and the release does not wait
   for it*: it also needs the «Documenti» tab, which the web does not have yet.
