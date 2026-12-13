# Parity between the interface and the MCP tools, and what an exercise of every tool found

Status: proposal for the owners, 12 December 2026. tsk T161. Nothing here is built: each gap below waits for the
owners' answer (§6). The fixes of the defects found are their own pull requests (§3).

Asked on 12 December, in the owner's words: «Fai anche uno stress test di tutti i tool MCP, assicurati che ci sia
una parità tra quello che può fare l'umano con l'interfaccia e quello che si può fare tramite MCP.»

Decisions this rests on: D-008 (remote MCP with sign-in, expiring tokens, limits), D-051 (destructive actions through
MCP only with the user's confirmation), G-621 (client data only in the desktop app), G-674 (the MCP does what the user
does: «è un'estensione»), G-716 (a document's content only by a tool of its own), G-719 (the firm's settings through
MCP, behind a confirmation), G-726 (a file of the computer only through LexCraft's own dialog), G-669 (traces are
corrected by the user's own AI). Specs: `2026-10-02-mcp-spike-design.md`, `2026-10-04-mcp-second-round-design.md`,
`2026-12-05-mcp-2026-07-28-design.md` (online), `2026-12-08-desktop-local-mcp-design.md` (local).

## 1. How the tools were exercised

- **Local MCP, the desktop app's (`work_*`, 65 tools).** The core's local server (`npm run build:local`) and
  lexcraft-mcp's local entry (`npm run build:local`) were started on a throwaway data folder, with a key made for the
  run. The connection and the user's yes were played as `lexcraft-app`'s `scripts/mcp-flow.mjs` does. The installed
  app and its data were never touched. There were about 215 calls: every tool with valid input, then empty, too long,
  wrong type, unknown codes and ids, rows in the trash, stale versions, two writes of the same version at once, a
  read-only connection calling a write, and an unknown tool. Invented data only.
- **Online MCP (`omnilex_*`, `lingolex_*`, 21 tools listed on the development stack).** These ran against the shared
  development stack, with two accounts made for the run. About 100 calls, among them every tool against the other
  account's dossier, entries, cards and files, with the permission to delete off and then on. Sources were read a few
  times, one call at a time: no load on Normattiva, EUR-Lex, Italgiure or the courts. Not exercised:
  - glosses and courses are switched off on the development stack, so `omnilex_glossa_voce` and the four
    `lingolex_*` course tools were not listed and not run;
  - the files of a practice (`omnilex_deposita_atto`, `omnilex_leggi_file_pratica`) answer «L'archivio dei file della
    pratica non è configurato su questo server» there, so their success path was not run.

## 2. What held

- **Another user's things.** No online tool reached the other account's dossier, entry, note, card or file, by id
  or by name. This held with the permission to delete on and the user answering yes. The refusal comes before the
  user is asked: no dialog names another user's dossier. The other account's dossier and card were unchanged
  afterwards.
- **Deletions.** These behave as D-051 asks:
  - with the permission off, a deletion says where to turn it on;
  - with it on, «no» deletes nothing;
  - an unknown entry in the list stops the whole deletion;
  - two deletions of the same dossier at once trash it once, and the second says it is not there.
- **Versions.** Two edits of one practice with the same version at once: one is written, the other gets «La scheda è
  stata modificata altrove».
- **A read-only connection** of the desktop app does not list the writes, and a call of one is refused as an unknown
  tool.
- **Limits.**
  - Wrong types, values that are too long and malformed codes are refused by the tool's schema before anything is
    sent.
  - The app's own refusals reach the model in Italian.
  - The local channel allows 120 requests a minute per connection and 20 deletions a day. A tool that reads several
    routes (`work_leggi_pratica` reads 3, `work_studio` reads 5) spends one request for each route it reads.

## 3. Defects found, and their pull requests

The five found on 12 December, while invented data were written into the app through its MCP, were all reproduced:

| # | Defect | Cause | Fixed in |
|---|---|---|---|
| 1 | `work_crea_pratica` «ignores the name» | The name was stored on the practice's dossier, but no answer said it | core #894 (the answers carry `name`); lexcraft-mcp #16 (the description says where the name goes) |
| 2 | A task (`work_crea_impegno`, compito) loses its practice | The tool dropped `pratica` and `procedimento` for a task, and the core took a task's practice only as a dossier id | core #894 (`practice` by code); lexcraft-mcp #16 (sends it, also from a proceeding's code) |
| 3 | `work_aggiungi_parte` refuses `side` | The model guessed a court's word («plaintiff»); the app takes `ours`, `theirs`, `neutral` | lexcraft-mcp #16 (the roles and sides are listed) |
| 4 | «tenuta» refuses `nextHearing` as text | The app wants `{ date, time, title, mode }` | lexcraft-mcp #16 (a day alone becomes `{ date }`) |
| 5 | `work_crea_evento` refuses `status: done` | A new event is `to_do` or `draft` by design | lexcraft-mcp #16 (the description says so, and says to close it with `work_esito_evento`) |

«Quadro does not show a task that Agenda shows» is not the MCP's. The Quadro (`WorkQuadroView`) draws events only
(hearings, terms, checks), while the Agenda also draws tasks. Whether the Quadro should show today's tasks is a
question for Luca (§6, Q7).

The exercise found more, also fixed in lexcraft-mcp #16:
- a task's practice and proceeding of two different practices are refused;
- the agenda of a person or an area that names none is refused (it answered a bare «Non trovato.»);
- the descriptions now say the values the app takes for areas, the settings of a rule, what an issued fee document
  needs, and the shape of an event's proposals.

lexcraft-mcp #17 fixes the end-to-end proof's count of the online tools: it had not been updated for the practice's
three tools and the traces' three.

### 3.1 Findings not fixed here

- **A decision cited with the wrong section is filed under the right one, silently.** «Cass. civ., sez. III, n.
  31310/2024» was added as «Cass. civ., sez. un., sent. 6 dicembre 2024, n. 31310». The number identifies the decision,
  so the entry is right. But the citation the model wrote was wrong, and nothing told it so; the model only learns it
  if it reads `citation` in the answer. A warning in the outcome («sezione indicata: III; della sentenza: sezioni
  unite») would let the model correct its own text. This is the citation reader's work, beside T158.
- **A subject's e-mail is stored as written** (`email: "nope"` is accepted by `work_crea_soggetto`). The page may do
  the same. The owners should say whether the address book should check the form of an e-mail and of a PEC.
- **A read that fails part-way is not an error.** `work_leggi_pratica` of an unknown practice answers successfully,
  with «errore» in each of its three parts. A model sees the text, so nothing is lost, but a client that only looks at
  `isError` does not see the failure. Proposal: `isError` when every part failed.

## 4. Parity: the desktop app's Work

The local MCP was designed to do what the lawyer does in Work (G-674). The channel's allow-list
(`apps/server/src/local/mcp.ts`, `MCP_ROUTES`) was compared with every route of `/api/work`, and the tools with the
allow-list. Every route the channel lets through has a tool. The routes left out are these:

| What the lawyer does in Work | Routes | MCP | Why, or proposal |
|---|---|---|---|
| Rename a practice | the dossier's rename (`PATCH /api/dossiers/:id`), or the practice folder's `titolo` | none (`work_modifica_pratica` refuses `name`) | **Gap.** Proposal: `name` in `work_modifica_pratica`, written to the dossier as the folder's rename does (`renamePractice`) |
| Read norms and decisions from Work | the sources' forwarding (`src/local/sources.ts`) | none | **Gap against the local spec.** §4.2 lists `lexcraft_leggi_norma`, `lexcraft_leggi_sentenza` and `lexcraft_cerca_sentenze`, and none was built. Proposal: build them as the spec says |
| Document templates: list, read, write, copy, preview, export, trash, restore | `/document-templates…` (11 routes) | none | **Gap.** They came after the local MCP's spec (`2026-12-10-work-document-templates-design.md`). Proposal: read and preview through MCP; writing them behind a confirmation, as the rules are (a template is reused in every practice) |
| A document from a template | `POST /documents/from-template` | none | **Gap.** Proposal: a tool that makes it, as `work_importa_documento` adds a document (no file of the computer is involved) |
| The letterhead | `/letterhead`, `/letterhead/logo` | none | **Gap, small.** Proposal: leave it to the page (a logo is a file) |
| Excel: export, import | `/excel/export`, `/excel/import/…` | none | **Human only on purpose** (local spec §4.3: exports and backups of the file) |
| The practice folder: review, conflicts, deletions, rewrite | `/folder…` | none | **Human only, proposed.** It reconciles files on disk with Work; each choice is the lawyer's |
| A document's file and its preview; delete a document for good; empty the trash | `GET /documents/:id/content`, `/preview`, `DELETE …/permanent` | none | **Human only on purpose** (local spec §4.3, G-716) |
| Import a file, add a version | `POST /documents`, `/versions` | `work_importa_documento`, `work_aggiungi_versione` through the app's dialog | Parity, behind the lawyer's yes (G-726) |
| Which member the account is | `POST /members/:id/claim` | none | **Human only on purpose** (local spec §4.3, G-681) |
| Connect, list, revoke AI applications | `/api/local/mcp/…` | none | **Human only on purpose** (local spec §4.3: an AI never grants itself access) |
| Restore an impegno, a party, a member | — | `work_ripristina` refuses them («dall'app») | Partial. Proposal: open the impegno's restore when the core has one; parties and members are restored from their practice and the firm's page |

Everything else in Work has its tool, with the same rules as the page:
- practices, proceedings, events and their outcomes;
- impegni, subjects, parties and members;
- groups, lists, holidays and task templates;
- time, expenses, fee documents, collections and the totals;
- the documents' cards and text;
- the diary and the alerts;
- the rules, the trash and the restore.

## 5. Parity: LexCraft online

The online MCP has a narrower purpose than the local one: a connected application reads and enriches the user's
dossiers and Learn cards. The server's instructions say that searching and reading norms and decisions outside a
dossier «si fa con altri strumenti» (mcp-legal-it), so search and reading are out of its scope by design, not a gap.
The inventory covered about 140 actions of the web app outside Work: its routes (`apps/server/src/app.ts` mounts,
`services/visualex/app.py`) and the calls of lexcraft-web's services. The tables below group those actions. The
working inventory is in T161's report to Alfred.

Much of this line was drawn on 23 October in `2026-10-23-mcp-next-tools-design.md` (N2), and this section keeps to
it:
- §3: the MCP handles the user's own things and the texts of their dossiers;
- §4: open research is mcp-legal-it's;
- §5: «no tool updates or moves», and the AI never overwrites what the user validated;
- §6, C1: no tool publishes to the Forum (decision 189);
- §6, C3: renaming a dossier, starring, moving entries and editing a note are not for now (L5, 24 October).

Those rows say so below. The gaps are numbered P1 to P8. P5 is not used, because N2 holds the tasks. A gap that would reopen one of those decisions is marked **reopens**. N2's level A and B
tools that are still not built (A3 and B2/B3, the tasks; B4, the Forum read; B5, today's study counts) are not
repeated here.

### 5.1 Dossiers and practices

| What the user does | MCP | Status, and proposal |
|---|---|---|
| List, open, create a dossier (with norms, decisions, notes in one go) | `omnilex_elenca_dossier`, `omnilex_leggi_dossier`, `omnilex_crea_dossier` | Parity. The MCP can do more here: it adds norms and decisions written as citations |
| Rename a dossier, change its description, kind, color, tags | none | **Decided no for now** (N2 C3, L5). **P1 reopens it** only if the owners want it after G-674 («è un'estensione») made the local MCP update everything: `omnilex_modifica_dossier` (name, description, kind) |
| Add norms, decisions | `omnilex_aggiungi_norme_dossier`, `omnilex_aggiungi_sentenze_dossier` | Parity |
| Add a recital (EU) | none | **Gap P2.** Proposal: extend `omnilex_aggiungi_norme_dossier` to «considerando 26 GDPR» once the recitals' entries are stored (recitals plan, PR 4a) |
| Add a note to the dossier or to an entry | `omnilex_aggiungi_nota_dossier` | Parity: the note is marked as written by the application, for the user to validate |
| Edit or delete a note; edit an entry | none (a note goes only through `omnilex_elimina_voci_dossier`) | **Decided no for now** (N2 C3, L5; §5: the AI never overwrites what the user validated). **P3 reopens it narrowly**: `omnilex_modifica_nota`, only on the notes that application wrote and the user has not yet validated |
| Reorder or move entries; versions (snapshots); export to PDF; import a study dossier | none | **Human only, proposed**: arranging and archiving the dossier is the lawyer's |
| Delete entries, delete a dossier (to the trash) | `omnilex_elimina_voci_dossier`, `omnilex_elimina_dossier` | Parity, behind the permission and the user's yes (D-051) |
| See the trash, restore from it | none | **Gap P4.** Proposal: `omnilex_cestino` to list what this application deleted and restore it. A restore deletes nothing; emptying the trash stays human |
| The dossier's tasks: list, create, complete | none | **Proposed in N2** (A3 `omnilex_compiti`, B2, B3; its questions §10 G5 and G7 still open). Now also bound to G-621 and T160 (where tasks live): no change proposed here |
| Instructions for Claude: read / write | read in `omnilex_leggi_pratica` / none | **Writing stays human, on purpose (proposed)**: an application must not write the instructions it obeys. A text it read could make it do so |
| The practice's files: list, read as text, store a draft as a file | `omnilex_leggi_pratica`, `omnilex_leggi_file_pratica`, `omnilex_deposita_atto` | Parity for what an AI writes. Uploading a file of the computer, downloading the file and deleting it stay human |
| Drafts in the «Atti» panel | none | **Question Q5**: the panel's drafts (`routes/atti.ts`) and `omnilex_deposita_atto`'s files are two homes for the same thing |
| Accept, change or reject an assistant's gloss; validate an application's note | none | **Human only, on purpose**: the user's validation is the point (glosses D8) |

### 5.2 Learn

| What the user does | MCP | Status, and proposal |
|---|---|---|
| List, open, create, delete cards | `lingolex_le_mie_card`, `lingolex_leggi_card`, `lingolex_salva_card`, `lingolex_elimina_card` | Parity |
| Edit a card | none | **Decided no** (N2 §5: nothing edits the user's cards). **P6 reopens it narrowly**: `lingolex_salva_card` with a card's `id` updates a personal draft that application made; a card the user wrote, proposed or had validated is never changed by an AI |
| Propose a card to the community, withdraw it | none | **Human only, proposed**: proposing is a public act under the user's name |
| Spaced review, lessons, taking a module or an exam | none | **Human only, on purpose**: the learner's own answers are what is measured |
| Courses: list, create, add modules and exams | `lingolex_percorsi`, `lingolex_crea_percorso`, `lingolex_aggiungi_modulo`, `lingolex_aggiungi_esame` | The MCP can do more here: the web has no page that creates a course (**Q7**, for Luca) |
| Rename a course, delete a course or a module | none | **Gap P7.** Proposal: deleting a course or a module the application made, behind the user's yes, as a dossier. Renaming one is an update, so it **reopens** N2's rule |
| Exam traces: list, read, correction package | `lingolex_tracce`, `lingolex_leggi_traccia`, `lingolex_correggi_traccia` | Parity (G-669: the user's own AI corrects) |
| Accept the study-material declaration | none | **Human only by nature** (a declaration) |

### 5.3 Reading, search, Forum, settings

| Area | MCP | Status, and proposal |
|---|---|---|
| Search, the reader, decisions, EU, Massimario, compare, export | none | **Out of scope by design** (the server's instructions: other tools, mcp-legal-it). One exception, proposed as **P8**: the user's own highlights and notes on an article (`routes/annotations.ts`, `highlights.ts`), read-only. They are the lawyer's work on the text, and no other tool has them |
| Bookmarks, history, quick norms, aliases, norm-update alerts | none | **Human only, proposed**: the page's own conveniences |
| Forum: threads, comments, votes, reports, profile, environments and suggestions | none (`omnilex_glossa_voce` only proposes a gloss) | **Human only, decided** for publishing (N2 C1, decision 189). The rest of the Forum's writes (comments, votes, reports) are proposed human-only on the same ground: they are public, under the user's name. Reading the public dossiers is N2's B4, not built |
| Labs (MERL-T): ask the experts, feedback, graph, contributions | none | **Human only for now**: behind its consent (MERL-T privacy round); to revisit with the experts' own MCP plans |
| Account, password, sessions, export and deletion of the account, OAuth consent, connected applications and their permission to delete, MERL-T consent | none | **Human only by nature** (D-008, D-051: an AI never grants itself access) |
| Account quota for connected applications | `omnilex_stato_account` | The MCP can do more here: the settings page does not show the quota (**Q7**, for Luca) |

## 6. Questions for the owners

Each gap is built only after its answer. The cheapest default, if nobody answers, is in brackets.

- **Q1 (local).** Build the three readers of sources the local spec promised (`lexcraft_leggi_norma`,
  `lexcraft_leggi_sentenza`, `lexcraft_cerca_sentenze`)? [yes: they are in the decided spec]
- **Q2 (local).** Should the practice's name change through `work_modifica_pratica`? [yes]
- **Q3 (local).** Document templates and a document made from a template, through MCP: reading and making a document
  freely, writing a template behind the user's yes? [reading and making only]
- **Q4 (online).** The Forum's comments, votes and reports, human-only like publishing (decision 189)? [yes]
- **Q5 (online).** The «Atti» panel's drafts and the files `omnilex_deposita_atto` stores: one home or two? [no change
  until T160 says where documents live]
- **Q6 (online).** P1, P3, P6 and the renaming in P7 would reopen L5 and N2's rule that no tool updates. Does G-674 («è
  un'estensione»), said of the local MCP, apply online as well? [no: L5 stands until the owners say otherwise]. And
  which of the gaps that reopen nothing: P4 (the trash: list and restore what the application deleted), P7 (delete a
  course the application made) and P8 (read the user's highlights and notes on an article)? [P4: it deletes
  nothing and undoes the AI's own deletions]
- **Q7 (for Luca).** The MCP can do two things the interface cannot: make a course, and read the connected
  applications' quota. Should the pages catch up? And should the
  Quadro show today's tasks, as the Agenda does?
- **Q8 (local).** The channel allows 120 requests a minute. Writing a whole studio's invented data met it several
  times. Keep it, or raise it for writes in bulk? [keep: the message says to wait a minute]
- **Q9 (online).** When a decision's citation names a section that is not the decision's, should the outcome warn
  the model (§3.1)? [yes, with T158's citation work]

