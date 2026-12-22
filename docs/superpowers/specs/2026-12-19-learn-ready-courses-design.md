# Learn: ready-made courses for the bar exam (T209, second part)

Date: 19 December 2026. Status: **decided, not built** (§6: G-825…G-829 and the signature on 19 December, G-843 on 21 December
2026). No question is open. The plan and the migration's reservation come first when it is built.

## 1. What was asked

Alfred, relaying Guglielmo on 19 December: after the community's cards, courses made by us — «Esame di avvocato:
civile», «penale», «amministrativo» — built from the exam traces (T210), cards and norms, which anyone can enrol in.
On the empty page, how to ask one's own AI for a course through MCP. In production today: 0 courses, 70 traces, 86
cards, the switch `lingo_courses` on. This note says how a ready course is built, who curates it and how it is
updated.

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

1. **The signature** (G-826, then Guglielmo on 19 December: «firmiamolo con admin»): the ready courses, the civil
   one first, are written on and signed by the **administrator's account**, not an owner's own. The signer stays a
   field of the course, `lingo_corsi.firmatario_id` (a user), set by an administrator, so a later course can be signed
   otherwise without a change of code. The name shown is the signer's public name, as the Forum shows an author
   (`forum/views.ts` `userView`): the Forum profile's name, or the account's username when it has none. The signer
   is the administrator account **`lexcraft-admin`** (Guglielmo, 19 December: «sì, lexcraft-admin con LexCraft —
   Redazione»), which gets a Forum profile with the pseudonym **«LexCraft»** and the qualification «Redazione», so
   the course reads «a cura di LexCraft — Redazione». In production today `lexcraft-admin` has no Forum profile:
   that profile is created **after the release**, from the interface, signed in as `lexcraft-admin`, by Alfred with
   Guglielmo (no session of ours holds that account's password, nor asks for it).
   The account carries a flag set by an administrator (`users.lingo_redazione`, read from the database on each
   call, as `lingoValidatore`), and only a flagged account's course can be made ready.
2. **The drafting**: an agent (Azzone's line, the Gymnasium) connects to the administrator's account through MCP and builds
   each course with the existing tools, from:
   - the **traces** of the subject (T210: ministry's and third parties' collections, marked as such): each module
     opens on the traces that test it;
   - **the final exam is both** (G-827: «Tutti e due»): a written trace under the exam's conditions (the simulation
     of `/learn/tracce/:id/simulazione`, corrected by the learner's own AI, G-669) and the A1 quiz on the course's
     cards; the course is passed when both are;
   - the **norms and decisions** the traces call for, in the course's dossier (resolved at the source, as any dossier);
   - **cards**: the course's own cards only (G-828: «No, per ora solo le schede del percorso»); the community's
     cards are not offered inside a course for now.
3. **The review** (G-825: «I validatori di Learn»): Learn's validators (`lingoValidatore`) review each module and
   its cards before the course opens, in a queue of their own beside «Da validare»: approve, or a remark the agent
   answers with a correction. An item is approved with **two approvals, of two different validators** (G-843: «Due,
   come oggi»), the same threshold as a community card's; a module opens when every item has both. Until the whole course is
   approved it is the signer's private course, as today.
4. **Opening**: an administrator marks it ready (`lingo_corsi.pronto_il`) once the validators approved it; from then
   it is listed to everyone in «Percorsi», «a cura di <the signer's name>», with the date of its last revision.
5. **The order** (G-829): «Esame di avvocato: civile» first, built, reviewed and opened before penale and
   amministrativo are started.

## 4. Enrolling and studying

- «Iscriviti» creates the learner's enrolment, their copy of the dossier (as a public dossier is downloaded), and the
  course's cards enter their review module by module, as they do for the author today (§2 (c)).
- Progress, mastery, the goal and the exam date are each learner's, in the tables that already hold them per
  enrolment.
- A learner's questions or flags on an item go to the validators and the signer (the item report that exists,
  `POST /:id/domande/:domandaId/segnala`).

## 5. How a ready course is updated

- **Corrections in place**: a wrong answer, a stale norm, a better explanation are edited on the signer's account and
  approved again by two validators, as at the opening;
  enrolled learners see the corrected item at their next pass; a card corrected keeps its review history.
- **New modules** are added at the end of the programme (`moduliPrevisti` grows); a learner who had passed the course
  keeps «superato» and sees the new modules as optional.
- **Nothing is removed under an enrolled learner**: a module that is wrong is hidden from new enrolments and marked
  «ritirato» for the others, with their progress kept.
- **The law changes**: the dossier's norms are watched as any saved norm (the existing watcher); a change opens a
  task for the signer's account, and the affected items say «in revisione» until corrected.
- Each revision is dated on the course's page («ultima revisione: …»).

## 6. The owner's decisions (19 and 21 December 2026)

| G | Question | Answer, word for word |
| --- | --- | --- |
| G-825 | Who reviews a course before it opens | «I validatori di Learn» |
| G-826 | Who signs it | «Uno di voi due, con il proprio nome» (which one per course: a field, not fixed) |
| — | Who signs it, revised | «firmiamolo con admin» (the administrator's account; the field stays) |
| — | Which account, and its name | «sì, lexcraft-admin con LexCraft — Redazione» |
| G-827 | The final exam | «Tutti e due» (a written trace under exam conditions, and the quiz on the cards) |
| G-828 | The community's cards inside a course | «No, per ora solo le schede del percorso» |
| G-829 | The order | «Prima civile, poi penale e amministrativo» |
| G-843 | How many approvals make an item valid (21 December) | «Due, come oggi» |

## 7. What the build needs

**Steps, in order.** (1) The plan and the migration's reservation. (2) Server, then web, in small pull requests.
(3) The release. (4) **After the release, by Alfred with Guglielmo:** sign in as `lexcraft-admin`, create its Forum
profile (pseudonym «LexCraft», qualification «Redazione»), give the account the flag `lingo_redazione`. (5) The
agent builds «Esame di avvocato: civile» on that account through MCP; Learn's validators review it, two approvals an
item; an administrator opens it. (6) Then penale and amministrativo.

One migration (reserved through Alfred): `users.lingo_redazione`, `lingo_corsi.pronto_il`, `lingo_corsi.firmatario_id`,
the validators' approvals of a module's items (one row per validator, two needed), the `ritirato` mark on a module. Server: enrolment of others in a ready course, the dossier's copy, course cards in enrolled learners' review,
the list of ready courses. Web: «Percorsi» lists the ready courses with «Iscriviti»; the empty page explains how to ask
one's own AI for a course: «Collega la tua app di IA (Impostazioni → Collega un'app AI) e chiedile: “Crea un percorso
di Learn su …”: userà gli strumenti di LexCraft per scriverlo nel tuo account». The courses' content is written by the
agent on the signer's account, not in the repository.
