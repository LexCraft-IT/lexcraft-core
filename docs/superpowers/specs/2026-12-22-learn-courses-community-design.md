# Learn's courses: guided creation, one's own files, every subject, notes, the community

Date: 22 December 2026. Status: **proposed**, asked for by Luca; nothing here is merged before both owners agree on §7.
Guglielmo asked on the same day to close what is open before new features: these pull requests can wait.

Builds on, and never beside: the courses (A1, `2026-10-23-gymnasium-courses-design.md`), the ready-made courses (decided,
not built, `2026-12-19-learn-ready-courses-design.md`), the publication of courses (A3, draft,
`2026-10-25-gymnasium-courses-forum-design.md`), the community's cards (T209).

## 1. The five parts, in the order they can be merged

| Part | Where | State |
| --- | --- | --- |
| 1. Every branch of law | contracts, core, mcp, web | built |
| 2. Guided creation | web | built |
| 3. Notes in the lessons | core, web | built |
| 4. Publishing a course | core, web | designed (§5): it needs answers 3 and 4 of §7 |
| 5. One's own files | core, mcp, web | designed (§6): it needs answer 5 of §7 |

## 2. Every branch of law

- **One table**, `apps/server/src/lingo/subjects.ts`: id, name, area. The database's enum holds the same ids (a type error
  and a test when they differ). `scripts/contract/build.mjs` copies it into `contract/pins.json` (`study_subjects`), and
  the web (`constants/subjects.ts`) and the MCP server (`src/subjects.ts`) test their copies against it.
- **29 subjects in 7 areas**: the five of today, 23 more, and «Altra materia».
- **Where the list was written before:** the enum, a zod list in the glosse's controller, a maximum of 5 in the Forum's
  profile, one count per subject in the communities, the MCP server's cards and courses, and the web's type, names, hues
  and emblems.
- **The interfaces do not grow by 24 rows.** Selects group by area. Progress lists show the bar exam's five and any other
  subject with a card or a review. The Forum's side list shows the five and a select for the rest.
- **The traces stay on the bar exam's three** in the assistant's tool: that is what the exam asks.
- **PostgreSQL cannot remove a value of an enum.** The list is therefore approved before the merge, not after.

## 3. Guided creation

A page in «Percorsi» (`/learn/percorsi/nuovo`) asks, in this order: subject and topic, goal and date, starting level, time
(minutes a day, days a week), materials and the right to use them, preferences. Beside it, the prompt for the user's own AI
is written as they answer, with what is still missing. The prompt tells the AI to read `lexcraft_schema_card`, to propose the
programme, to wait for the user's yes, then to write the dossier, the course, the modules, the cards and the exam.

- The number of modules is **suggested** from the time declared, never above the server's 40.
- Nothing of the form is sent to LexCraft. The draft stays in the browser and is cleared at sign-in and sign-out.
- The rules of a course are not copied into the prompt: they stay in `lexcraft_schema_card`, so there is one text to keep.

## 4. Notes in the lessons

- A note is tied to words of a lesson's block: `(start offset, quote)` in the block's plain text, the coordinates the
  lesson's highlights already use. A block never changes once written, so an anchor holds. The server
  checks sizes and that the block is of this course, not that the quote is the slice at its offset: that would need a second
  parser of the lesson's format, and a wrong place harms only its author. The web underlines the words only where the two
  agree, and lists every note. Root rule 23 is about `article_text` and is not touched.
- It belongs to the **enrolment**, not to the course: `lingo_corsi_note`. Publishing a course therefore cannot carry a note.
- It is personal, not a glossa: no assistant tool reads it, no one else sees it. It is in the account's and the course's
  export, follows the course into the trash and back, and goes with the account.
- **Highlights stay in the session**, as decided for A1 (§8 there). Only a note is saved, because the user writes it to keep.
- The privacy notice's row on Learn names cards, reviews, lessons, points and progress; notes are named in the row on study
  work. Whether the Learn row should name them too is for the owners (§7, 2).

## 5. Publishing a course (designed, not built)

What Luca asks and what is already decided meet in one mechanism: **someone who is not the author enrols**, with their own
progress and their own copy of the dossier, and the course's cards enter their review. The ready-made courses need it
too (§2 (b) and (c) of their spec). It should be built **once, first, as a pull request of its own**.

On top of it, for the community:

1. **Before publishing**, one screen shows exactly what becomes public: title, description, competences, lessons, questions
   with their explanations, exam, cards, dossier. It also says what never does: notes, highlights, progress, goal and exam date, answers,
   files.
2. The author ticks that they looked for names and client facts, and accepts a **versioned declaration**, distinct from
   the one on study material: the text is theirs, or they may publish it. A course made from a textbook or from someone
   else's lectures may reproduce protected work: whether it does is a question of each case, not something the software can check.
3. **Publishing and enrolling are human acts on the web**: no assistant tool does either (decision 189).
4. Others **find** it in «Percorsi» → «Della comunità», by subject, words and rating; **rate** it once enrolled; **report** it into the queue the
   community's cards already use; moderators hide it, the author withdraws it.
5. **General and vertical.** A course is private until its author publishes it, so a very specific one simply stays personal.
   «General courses curated by the community» are the published ones validators have marked «Verificato», per module.
6. **Withdrawal**: by the author, enrolled learners keep what they have; by a moderator for rights, access ends for everyone (A3, §7).

The enrolment pull request also has to look at the trash: a course's restore writes back only the author's enrolment, but every
state, outcome and note of the payload.

The migration's name is taken when the work starts.

## 6. One's own files (designed, not built)

Today no file reaches LexCraft (G-362), and three texts say so: the declaration on study material, the empty page, the
privacy notice. The proposal keeps the promise's core: **the file itself is still never uploaded.**

- The browser reads the file (PDF, DOCX, TXT, Markdown) and extracts its **text**. The page shows it, and the user can remove parts.
- Only that text is sent, to a table of its own, tied to the user and to the course being created.
- **Who reads it:** the user, and the assistant the user connected, through one read-only tool while the course is being
  written. No one else, no moderator, no publication, no training.
- **How long:** 30 days from the upload, or until the user deletes it, whichever comes first. A sweep deletes it. Backups keep it for as long
  as they keep everything else: the notice must give that figure.
- **Limits:** 10 files a course, 400,000 characters a file. A scan without text is refused with a clear message: no OCR.
- **Never client documents:** the page says so before the choice of a file. The text is not pseudonymised.

The web has no reader of PDF or DOCX today: this part adds a dependency. The migration's name is taken when the work starts.

**Proposed text for the privacy notice** (Italian, both copies together; not applied by any of these pull requests):

> **Materiali di studio che carichi** · Il testo dei file che scegli per creare un percorso (il file resta sul tuo
> dispositivo: il testo lo estrae il browser), il nome del file e la data · Far leggere il testo all'assistente di IA che
> hai collegato, perché scriva il percorso che gli chiedi · Esecuzione del contratto (art. 6, par. 1, lett. b, GDPR).
>
> Conserviamo il testo per 30 giorni dal caricamento, o meno se lo elimini prima. Lo leggono solo il tuo account e
> l'assistente che hai collegato. Non entra nei percorsi pubblicati. Non caricare documenti di clienti né dati personali
> di altri.

The legal basis repeats the one the notice already gives for connected AI apps. Whether it fits this processing is for the
owners to confirm.

## 7. What the owners must decide

1. **The list of subjects** (§2). It sets aside G-363 («no» to a new subject, 22 October) and cannot be undone in the database.
2. **Notes** (§4): saved on the server, while highlights stay in the session. Is the difference right for the user? Does the
   privacy notice's row on Learn have to name them?
3. **Who may publish.** A3 asks that the author has passed the course and that no flag is open. Luca asks that a created
   course can be published. Proposal: publish without having passed it, shown as «non verificato», and require the review screen of §5.
4. **The licence.** G-374 chose CC BY-SA 4.0 for courses because the cards had it; since 19 December cards and Forum are CC BY 4.0.
   Proposal: CC BY 4.0 for courses too.
5. **Files** (§6). It sets aside G-362. It needs the yes of both owners to the privacy text and a new version of the declaration
   on study material.
6. **Ready-made courses first?** They wait on the same enrolment of others. Proposal: one pull request for it, then the
   ready-made courses and the community's courses, in either order.
