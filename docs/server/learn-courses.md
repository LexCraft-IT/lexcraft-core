# Learn: courses («Percorsi») and the short lesson

## Content and progress; the switch

**Gymnasium's courses, «Percorsi»** (A1; spec `docs/superpowers/specs/2026-10-23-gymnasium-courses-design.md`
§10; migrations `20261029100000_lingo_courses`, the thirteen tables, the two columns on `lingo_cards` and the
CHECKs, and `20261029100001_lingo_courses_declaration`, the ledger's `periodo` CHECK for `MODULO` (`M:<uuid>`)
and `PERCORSO` (`C:<uuid>`) and version 1 of `MATERIALE_STUDIO`; version 2,
`20261211100000_lingo_courses_declaration_v2`, says «LexCraft» and is skipped where an administrator saved one first). S1 holds the content side; S2 (no migration)
the study, mastery, the exam's attempts, the missions, the course page and `/oggi`, below. Content
(`LingoCorso` and the tables under it, the author's) is apart from progress (`LingoCorsoIscrizione` and under
it, one person's): content rows are never updated but for a course's title and `moduliPrevisti`, and a
correction is a new module naming the one it supersedes (`sostituisceId`). Behind the switch `lingo_courses`
(`app_switches`; `GET /api/features` answers `lingoCourses`): off, every `/api/lingo/corsi` route and `POST
/api/lingo/testi/MATERIALE_STUDIO/accetta` answer 404, the card route refuses a module, and the trash neither
lists, restores nor empties a `LINGO_CORSO` or `LINGO_CORSO_MODULO` entry (404; the sweep still expires it); the
rows stay. The admin's texts page still lists `MATERIALE_STUDIO`: admins are the owners. `GET
/api/lingo/srs/sessione` is strict: `?corso=` with a subject is a 400, with the switch off or a course not the
caller's a 404. Off also hides the course cards from the review (`reviewScope`), and nothing of a course is
credited: `evaluatePassed` and the courses' missions in `settleMissions` read the switch themselves.

### Routes

`routes/lingoCorsi.ts` over `lingo/courses.ts`: `POST /` (course, competences C1… in the order given, the
author's enrolment with a study dossier of the user's, locked `FOR KEY SHARE`; 409 `{ detail, richiedeTesto,
link }` until the current `MATERIALE_STUDIO` is accepted; 30 a user), `POST /:id/moduli` (one module whole, the
course locked `FOR NO KEY UPDATE`, so two writes queue and the limits hold; a module past `moduliPrevisti` is a
409, a correction never) and `POST /:id/esami` are a connected application's only (the session gets 403;
`lingo:courses:write`, counters `corso` 3 and `modulo` 40 a day); `GET /` (session and `lingo:courses:read`)
lists the caller's courses; `GET /:id/struttura` (token only) gives the assistant the content with its keys
except an exam's not yet handed in, the flags and the judgements; `PATCH /:id { titolo?, moduliPrevisti?,
obiettivo?, dataEsame? }`, `DELETE /:id`, `DELETE /:id/moduli/:moduloId` (a module never opened; 409 once a state row exists) and `GET
/:id/export` are the session's.

### The learner's goal and exam date

**The learner's goal and exam date** (G-488; migration
`20261117120000_lingo_course_goal`) sit on the enrolment, not the course: `obiettivo { tipo, nota }` (a kind of
`LingoCorsoObiettivo`, `ESAME_AVVOCATO`, `ESAME_MATERIA`, `AGGIORNAMENTO_NORMATIVO`, `ALTRO`, and a sentence of
1–200 characters, only with a kind: a CHECK; `''` is no sentence) and `dataEsame` (a Rome day, from today to
five years on when set, kept once it passes); null clears either, a goal replaces kind and sentence together.
`goalView` puts both on `GET /`, `GET /:id`, `/oggi` (in `corso`) and the PATCH's answer; the exports carry the
columns. Every read and write is scoped to the author: anything else is 404.

### The lesson's format; keys; cards of a course

The lesson
is a closed Markdown subset (`lingo/courseFormat.ts`): HTML, links but `[testo](#cN)`, images, code, other
heading levels, nested lists and every control character but `\n` are refused, never stripped; each `#cN`
names an entry of the enrolment's dossier, a norm or a decision, stored as a copy of its identity
(`rebuildNormEntry`, `rebuildDecisionEntry`) and its citation, with no call to the sources. The body limits are
`LIMITS` in `schemas/lingo/corso.ts` (a module's body measured first, 300,000 characters). An item's right key
is the column `corretta`, read only by an explicit `select` (`ITEM_SELECT`). `POST /api/lingo/cards` takes a
`moduloId` for the call and `competenze` (codes) per card: a token also needs `lingo:courses:write`, the module
must be the caller's (the user's row `FOR KEY SHARE`, then the module `FOR NO KEY UPDATE`), at most 20 cards a
module; such a card is `daPercorso` for good,
`POST /:id/proponi` refuses it (409, G-362), and `reviewScope` offers it from the Rome day after its module is
done. `GET /lingo/cards` and `/:id` carry `modulo: { id, corsoId, titolo, fatto } | null` (the session while the
switch is on; a token only with `lingo:courses:read` too).

### Trash, export, locks

The trash takes a course (`LINGO_CORSO`: content, enrolments, states, outcomes, attempts,
cards with their review rows; the dossier stays, answered for the toast) and a module never opened
(`LINGO_CORSO_MODULO`, with its corrections' ids); a course card in the card trash keeps its competences and
comes back detached when its module is gone; a dossier's trash records the enrolments that pointed at it and
links them again; a restore holds the limits again (30 courses, the programme, 40 and 60 modules: 409). The
account export carries `data.lingoCorsi` (the user's courses with their own enrolment, the keys of an exam not
handed in left out) and each card's `moduloId`, `daPercorso` and codes. Everything cascades from `User`;
`deleteUserAccount` locks the person's courses before their cards, the order the course trash takes (course,
modules, cards), and `createCourse` takes the user's row `FOR KEY SHARE` first, so neither deadlocks with it.

## Studying

**Studying (S2)**, the user's session only (a token gets 403; none is in the delegated table, so no token ever
settles XP): `lingo/courseStudy.ts` — `GET /:id/moduli/:moduloId` (the lesson; an item carries its key,
explanations and the caller's outcome only once answered), `POST …/apri`, `POST …/risposte { domandaId, scelta }`
(graded on the server; one outcome per item, a retry answers the stored one with `registrata: false`; the first
answer opens the module), `GET`/`POST …/aperta` (the model answer and rubric once the quiz is whole and, under 70%,
the hybrid's choice graded; the ticks sit on the open question's row, never scored, Q6), `POST …/fine` (the whole
quiz; `quizPercentuale` floored; idempotent), `POST /:id/domande/:domandaId/segnala` (an answered item; changes no
score, Q7), `POST …/ritira` (opened, and a live correction supersedes it), `POST /:id/esami/:esameId/inizia` (once
every counting module is done; one attempt per exam, never a key before the hand-in) and `…/consegna { risposte,
aperta? }` (graded at once: 70% overall and 60% on each competence, an item left blank is wrong; idempotent), then
`…/aperta { spuntate }` (the opinion's ticks once handed in, when the rubric is shown; never scored). Every
study write locks the course `FOR KEY SHARE` (the course and module trash take it `FOR UPDATE` first), then the
user's row `FOR KEY SHARE` (an account's deletion locks courses before it deletes the user), then the enrolment
`FOR NO KEY UPDATE`; the XP lock last.

## Mastery, the course page, check cards, missions

`lingo/courseMastery.ts` is mastery as a pure function (§4: five answers in
a Rome day make a session; «acquisita» at two sessions of 80% seven days apart; «da riprendere» at a fall under
60% after an acquisition); `lingo/courseProgress.ts` reads its answers (module and exam items whose choice was
graded, a course card's first grade of each Rome day from the log, «Bene» or «Facile» right, a withdrawn module's
items and cards left out) and writes «superato» (`evaluatePassed`, once, under the enrolment's lock: at an answer,
the end, a withdrawal, a hand-in, a course card's grade, the course page). `lingo/coursePage.ts`: `GET /:id` (the
competences' state and numbers, the modules, what «in preparazione» lacks, the exam's state with
`nuovoEsameDal`, the dossier, the cards `{ dovute, nuove, inAttesa, verifica }`; it settles credits left behind),
`GET /oggi` (per course: the module to suggest, none on a day one was done, and the due and check cards; writes
nothing), and the course's review: `GET /srs/sessione?corso=` adds **check cards** (`verifica: true`) for the
competences whose next session counts today, «da riprendere» first, never a new card or one graded today, none for a
competence whose reviewed cards cannot reach five answers today (they would be drilled daily), at most once every
seven Rome days (`wantsCheckCards`); after them an «acquisita» competence weekly from its last valid session, then
a «da iniziare» one with answers from the day after its first ones, then weekly (G-390: the constants
`CHECK_ACQUIRED` and `CHECK_UNSTARTED`, both on). **Missions:** «Completa un modulo» (30, at 70%, at
most two a Rome day, the rest credited by a later event or the course page) and «Supera un percorso» (100, for three
competences and three counting modules at least), settled in `settleMissions` with the events `modulo`, `esame`,
`corso` and a course card's `revisione`; neither is in «Le missioni di oggi».

## The short lesson

**The short lesson** (LC63; migrations `20261117100000_lingo_lessons`, `20261117100001_lingo_lessons_period`).
`routes/lingoLezioni.ts` over `lingo/lessons.ts`, session only (in no delegated row, so a token gets 403).
`POST /api/lingo/lezioni { materia }` builds 5–8 exercises from the subject's cards in `reviewScope` (at least
`LESSON_MIN_CARDS` = 4, else 409 with the reason; at most `LESSONS_PER_DAY` = 20 a Rome day, else 429): multiple
choice, true or false, article ↔ institute, a word taken out of a card's answer — the cards' own words, no sentence
of its own. `LingoLezione` (`lingo_lezioni`, cascade from `User`) stores them with their keys; the answer carries
none. `POST /:id/risposte { indice, risposta }` grades on the server, stores `{ indice, giusta }` and answers the
key; a second answer is `registrata: false`. The answer that completes the lesson sets `finitaIl` and, in its
transaction, `settleMissions` with `{ tipo: 'lezione' }` credits «Lezione» (`LESSON_MISSION`: 10, at most three a
Rome day, `L:<lesson id>`, fonte `LEZIONE`; not in «Le missioni di oggi»). The export carries `data.lingoLezioni`
without the exercises' words (cards' texts, often other people's).
