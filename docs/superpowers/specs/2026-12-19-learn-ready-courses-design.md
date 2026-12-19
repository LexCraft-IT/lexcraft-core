# Learn: ready-made courses for the bar exam (T209, second part)

Date: 19 December 2026. Status: short design, **questions open for the owner (§6)**; nothing to build before his answers.

## 1. What was asked

Alfred, relaying Guglielmo on 19 December: after the community's cards, courses made by us — «Esame di avvocato:
civile», «penale», «amministrativo» — built from the exam traces (T210), cards and norms, which anyone can enrol in.
On the empty page, how to ask one's own AI for a course through MCP. In production today: 0 courses, 70 traces, 86
cards, the switch `lingo_courses` on. This note says how a ready course is built, who curates it and how it is
updated, then stops for the answers.

## 2. What exists, and what a ready course lacks

- A course (A1, spec 2026-10-23-gymnasium-courses-design) is written by its author's AI through MCP
  (`lexcraft_crea_percorso`, `lexcraft_aggiungi_modulo`, `lexcraft_aggiungi_esame`, `lexcraft_salva_card` with
  `modulo`), with competences, modules (lessons, quizzes, open questions), course cards and a final exam, and a study
  dossier of its norms and decisions. It is **private**: the only enrolment is its author's, created with it
  (`lingo/courses.ts`).
- Publishing others' courses in the Forum (A3, spec 2026-10-25-gymnasium-courses-forum-design) is a draft, not built.
- So three things are missing for a ready course: **(a)** a way to mark a course as the association's, open to all;
  **(b)** enrolment of someone who is not the author, with their own progress and their own copy of the dossier;
  **(c)** the course's cards in the review of every enrolled learner (today `reviewScope` takes course cards only
  of their author, `courseCardModuleDone`).

## 3. How a ready course is built

1. **An editorial account**, «LexCraft — Redazione», an ordinary account with a new flag set by an administrator
   (`users.lingo_redazione`, read from the database on each call, as `lingoValidatore`). Only its courses can be
   ready courses; the flag is what makes a course public, not anything a body says.
2. **The drafting**: an agent (Azzone's line, the Gymnasium) connects to the editorial account through MCP and builds
   each course with the existing tools, from:
   - the **traces** of the subject (T210: ministry's and third parties' collections, marked as such): each module
     opens on the traces that test it, the final exam is a trace to write under the exam's conditions (the
     simulation of `/learn/tracce/:id/simulazione`, corrected by the learner's own AI, G-669);
   - the **norms and decisions** the traces call for, in the course's dossier (resolved at the source, as any dossier);
   - **cards**: new course cards written for it, and the community's validated cards on the same institutes offered
     beside them (referenced, never copied: they keep their author and licence).
3. **The review**: a person checks each module before the course opens (the owners, or someone they name: §6, Q1).
   Until then the course is the editorial account's private course, as today.
4. **Opening**: an administrator marks it ready (`lingo_corsi.pronto_il`); from then it is listed to everyone in
   «Percorsi», with «a cura della Redazione di LexCraft» and the date of its last revision.

## 4. Enrolling and studying

- «Iscriviti» creates the learner's enrolment, their copy of the dossier (as a public dossier is downloaded), and the
  course's cards enter their review module by module, as they do for the author today (§2 (c)).
- Progress, mastery, the goal and the exam date are each learner's, in the tables that already hold them per
  enrolment.
- A learner's questions or flags on an item go to the editorial account's queue (the item report that exists,
  `POST /:id/domande/:domandaId/segnala`).

## 5. How a ready course is updated

- **Corrections in place**: a wrong answer, a stale norm, a better explanation are edited by the editorial account;
  enrolled learners see the corrected item at their next pass; a card corrected keeps its review history.
- **New modules** are added at the end of the programme (`moduliPrevisti` grows); a learner who had passed the course
  keeps «superato» and sees the new modules as optional.
- **Nothing is removed under an enrolled learner**: a module that is wrong is hidden from new enrolments and marked
  «ritirato» for the others, with their progress kept.
- **The law changes**: the dossier's norms are watched as any saved norm (the existing watcher); a change opens a
  task for the editorial account, and the affected items say «in revisione» until corrected.
- Each revision is dated on the course's page («ultima revisione: …»).

## 6. Questions for Guglielmo (with my recommendation)

1. **Who reviews a course before it opens?** (a) the owners themselves; (b) one person they name per subject;
   (c) the validators of Learn. *Recommendation: (b), with the owners' final word for the first three.*
2. **The editorial account**: a new account «LexCraft — Redazione» (recommended), or courses signed by an owner?
3. **The final exam**: a written trace under the exam's conditions (recommended, it is what the exam is), the
   existing quiz exam of A1, or both?
4. **The community's cards inside a course**: referenced beside the course's own cards (recommended), or none until
   A3 is designed?
5. **The order**: civile first, then penale and amministrativo (recommended: one course fully reviewed before the
   next), or all three in parallel?

## 7. What the build needs (after the answers)

One migration (reserved through Alfred): `users.lingo_redazione`, `lingo_corsi.pronto_il`, the `ritirato` mark on a
module. Server: enrolment of others in a ready course, the dossier's copy, course cards in enrolled learners' review,
the list of ready courses. Web: «Percorsi» lists the ready courses with «Iscriviti»; the empty page explains how to ask
one's own AI for a course: «Collega la tua app di IA (Impostazioni → Collega un'app AI) e chiedile: “Crea un percorso
di Learn su …”: userà gli strumenti di LexCraft per scriverlo nel tuo account». The courses' content is written by the
agent on the editorial account, not in the repository.
