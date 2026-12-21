# Learn: the community's cards (T209)

Date: 19 December 2026. Status: decided by the owner (G-codes below), built (core #1002, #1004, #1005, #1007; web #278-#281).

## 1. What the owner asked and decided

Guglielmo, 19 December: «apri una nuova sessione dedicata a learn, voglio creare delle schede della comunità».
After the inventory, his answers to the six questions, word for word: «1. a, 2. c, 3. c, 4.b, 5. a, 6.ok».

| # | Question | Decision |
| --- | --- | --- |
| 1 | Who publishes a card to the community | Anyone with an account. The card is visible at once, marked «proposta». |
| 2 | Who validates | Mixed: everyone votes and reports; «validata» is decided by a validator. |
| 3 | What a card is about | A norm, a court decision, or an institute with no norm at all. |
| 4 | Formats | Question and answer (the four types, as today), plus true/false and fill-in-the-blank. The review is adapted (§5). |
| 5 | Personal data | A notice and a box to tick, «La scheda non contiene dati personali di clienti o di terzi», on every proposal. No automatic check. Reports (2) remain. |
| 6 | Review, signature, licence | Review by subject as today, plus «Aggiungi al mio ripasso» from the public page; signed with the author's Forum profile name; CC BY 4.0 for new proposals (cards already proposed keep the licence they were proposed under). |

Binding context: Learn lives on the web; the desktop app opens the browser for it (G-776), so nothing here is built in
lexcraft-app. The Forum's moderation and reports are reused, not copied.

## 2. What exists (core 1.85.0, web 1.86.0)

- `lingo_cards`: subject (five), institute, type (four), question, answer, explanation; states `BOZZA_PERSONALE →
  PROPOSTA_COMMUNITY → VALIDATA | DA_RIVEDERE | ARCHIVIATA`; at least one anchor on an article (`lingo_card_ancore`).
- Proposing (`POST /api/lingo/cards/:id/proponi`) is already open to every author, under the versioned notice
  `PROPOSTA_SCHEDA` v1 (CC BY-SA 4.0).
- Votes `APPROVATA | MIGLIORABILE | ERRATA` only by users with `lingoValidatore`, under thresholds an administrator
  sets (`lingo/validationSettings.ts`). A proposed card is visible only to its author and the validators.
- Review: one's own cards, plus the validated cards of the subjects switched on (`materieComunita`).
- XP: «scrivi» on a proposal, «convalida» on a validator's vote.

## 3. Data (migration `20261219130000_lingo_community_cards`, reserved)

### 3.1 Formats

New enum `LingoCardFormato { DOMANDA_RISPOSTA, VERO_FALSO, COMPLETAMENTO }`, column `lingo_cards.formato` (default
`DOMANDA_RISPOSTA`, so every existing card keeps its meaning). `tipo` stays: it says what a card is about (definition,
distinction, case, form of an act), `formato` how it is asked.

- `DOMANDA_RISPOSTA`: as today.
- `VERO_FALSO`: `domanda` is a statement; new column `vero BOOLEAN` holds whether it is true; `risposta` is the reason
  shown after answering (required, as today). CHECK: `vero IS NOT NULL` if and only if `formato = 'VERO_FALSO'`.
- `COMPLETAMENTO`: `domanda` is a text with one to five gaps written `[[word]]`, alternatives as `[[word|other]]`
  (each alternative 1–80 characters, at most four alternatives per gap). `risposta` is optional on input: when absent the server
  writes the text with each gap filled by its first alternative. The gaps are parsed by one function
  (`lingo/cloze.ts`) used by validation, review and serialisation.

### 3.2 Anchors

- Norm anchors: unchanged (`lingo_card_ancore`), now 0–10 instead of 1–10.
- Decision anchors: new table `lingo_card_sentenze (id, card_id → lingo_cards ON DELETE CASCADE, decision_key,
  etichetta, created_at)`, unique `(card_id, decision_key)`, 0–5 per card. A reference («Cass. civ., n. 31310/2024»)
  is resolved by the dossier's resolver (`norms/resolveDecisions.ts`): the key is `decisionKeyOf`, the label the
  citation it returns. Not resolved → the card is refused, as an unverifiable norm is today.
- No anchor at all is allowed: the institute is then the card's only subject. The primary anchor stays a norm
  anchor; a card with no norm has none.

### 3.3 Community

- `lingo_voti_comunita (card_id CASCADE, utente_id → users CASCADE, valore SMALLINT CHECK IN (-1, 1), created_at)`,
  primary key `(card_id, utente_id)`: «utile» / «non utile», the Forum's vote (`article_thread_votes`) for cards. Not
  on one's own card. A vote orders the public list and is shown to the validators; it never changes the state and
  earns no XP (a vote that pays invites voting for points).
- `lingo_segnalazioni_card`: the Forum's report shape (`article_thread_reports`): reason (the Forum's closed list),
  details, status, a copy of the card's text at the time (`testo_segnalato`, erased 90 days after closing; details
  and the moderator's note after 12 months, G-503, as the Forum's), who resolved it and when. Unique
  `(card_id, utente_id)`; reporter `ON DELETE SET NULL`. `card_id` has **no foreign key**, as the Forum's reports
  (they outlive their glossa): an author cannot erase the reports on a card by withdrawing and trashing it.
- `lingo_cards.nascosta_il TIMESTAMP NULL`, `nascosta_motivo TEXT NULL` (the Forum's categories): a moderator hides a
  reported card; hidden cards leave the public list, the panel under the article (`routes/lingoArticolo.ts`) and
  everyone else's review, and come back when shown again. Hiding survives a withdrawal: a hidden card cannot be
  proposed again until a moderator shows it.
- `lingo_schede_aggiunte (utente_id CASCADE, card_id CASCADE, created_at)`, primary key `(utente_id, card_id)`: the
  cards a person added to their review from the public page.
- `lingo_cards.senza_dati_personali_il TIMESTAMP NULL`: when the author ticked the box on the current proposal; set
  by `proponi`, cleared by `ritira` with `proposta_testo_id`. CHECK: not null in `PROPOSTA_COMMUNITY` for proposals
  made under v2 or later (enforced by the route; the CHECK only says «null in BOZZA_PERSONALE»).
- `lingo_revisioni_srs.esatta BOOLEAN NULL`: for true/false and fill-in-the-blank, whether the answer was right.

### 3.4 Texts

A new version of `PROPOSTA_SCHEDA`, numbered one above the highest stored (v2, unless an administrator has already
saved one from the admin screen: then v3 or later; the SQL computes it, so the migration is right in both cases).
Body, in Italian:

> La scheda sarà pubblica: la vedono tutti gli utenti di LexCraft, con il nome del tuo profilo del Forum, e chiunque
> potrà aggiungerla al proprio ripasso, votarla e segnalarla.
>
> Pubblicandola la metti a disposizione con la licenza Creative Commons Attribuzione 4.0 Internazionale (CC BY 4.0,
> https://creativecommons.org/licenses/by/4.0/deed.it): chiunque può riprodurla e rielaborarla, indicando te come
> autore. La licenza non si revoca per le copie che altri hanno già fatto.
>
> Non scrivere nelle schede dati personali, tuoi, dei tuoi clienti o di altre persone. A ogni proposta te lo
> chiediamo di nuovo.
>
> Finché non è validata puoi ritirarla e tornerà una tua bozza. Se viene validata resta anche se cancelli il tuo
> account, senza il tuo nome.

Confirmation «Ho letto e accetto», action «Pubblica». Cards proposed under v1 keep `proposta_testo_id` = v1 and are
shown with CC BY-SA 4.0; the public view shows each card's own licence, read from its text version.

The Forum moves to CC BY 4.0 too (Guglielmo, 19 December: «a, e CC BY 4.0 anche per il Forum»): the same migration
writes a new version of `CONTRIBUTO_COMMUNITY`, numbered as above, equal to v1 word for word except the licence
paragraph, which reads «… con la licenza Creative Commons Attribuzione 4.0 Internazionale (CC BY 4.0,
https://creativecommons.org/licenses/by/4.0/deed.it): chiunque può riprodurli, citarli e rielaborarli, indicando te
come autore …», and «VisuaLex» becomes «LexCraft». Today the Forum asks nobody to accept this text: no code reads
`CONTRIBUTO_COMMUNITY`, and every glossa is written with `licence_text_id` null («No licence check yet (pending
PR2c)», `articleDiscussionController.ts`). So the licence that binds the Forum's contributions is the one the notice
states, CC BY 4.0; the new version only makes the stored text agree. Asking for the acceptance in the Forum is
that pending piece; Alfred, 19 December, puts it in this round as a PR of its own after the cards (plan C4, W4):
whoever publishes a glossa, a reply or a comment accepts the current version once, `licence_text_id` is stored, and
what was published before stays as it is.

## 4. Server

### 4.1 Creating and editing

`cardInputSchema` gains `formato`, `vero`, `sentenze: [{ riferimento }]` (0–5); `ancore` becomes 0–10. Format rules
(§3.1) are checked in `lingoCardCreateSchema` with one error per rule, in Italian. MCP callers (`lingo:cards:write`)
get the same: an MCP client that sends none of the new fields creates the card it created before.

### 4.2 Public reading — `GET /api/lingo/comunita`

The user's session only, as every community route: a connected application reads nothing here (a reader's votes
and additions are theirs, and the authors' names are the Forum's). Login required, as everything beyond reading norms (G-774). Lists
`PROPOSTA_COMMUNITY` and `VALIDATA` cards that are not hidden, with filters `materia`, `formato`, `tipo`, `stato`
(proposta | validata), `normaKey`, `decisionKey`, `q` (institute and question), and order `recenti | votate`.
Each card: the card's fields, its anchors and decisions, its licence, `autore` (the Forum's `userView`: the profile's
name, «utente cancellato» when the account is gone, «nome ritirato» when the owners withdrew it; a person without a
Forum profile is shown by their username, as in a glossa), `punteggio` (sum of votes), `mioVoto`, `aggiunta`
(in my review), `mia` (I wrote it). `GET /api/lingo/comunita/:id` reads one, 404 for hidden or private cards except
to its author and to the moderators of its subject (`moderatesSubject`).

### 4.3 Community actions (session only)

- Daily limits per person, as the Forum's (`forum/limits.ts`): votes, reports, proposals.
- `PUT /api/lingo/comunita/:id/voto { valore: 1 | -1 | 0 }` (0 removes). Not one's own card (409).
- `POST /api/lingo/comunita/:id/segnala { motivo, dettagli? }`, once per person and card (409 on the second).
- `POST /api/lingo/comunita/:id/aggiungi` and `DELETE …/aggiungi`: in and out of my review.
- The validators' queue (`/api/lingo/validazione/coda`) shows `punteggio` and the count of open reports, and orders by
  score then age.

### 4.4 Who validates

As today: a person with `lingoValidatore`, given by an administrator. The Forum's subject validators
(`forum_subject_roles`) are not folded in: the queue, the mission «convalida» and the account's flag read
`lingoValidatore` alone, and widening them is a change of its own. The rule (`stateAfterVotes`) and the thresholds
stay; «one validator decides» is the administrator's setting `SOGLIA_APPROVAZIONI = 1`, set from the admin screen.

### 4.4b Others' data on a card (withdrawal, trash, deletion)

Once a card is public, other people's data hang on it: their review states and history, their additions, their votes.
Today's code assumes a personal card has none (`trash/trash.ts`), and the cascades would erase them. So:

- `ritira` (and «Togli i miei contributi») is refused with 409 when someone else has added the card, reviewed it or
  voted on it: the author may instead «togliere» it (`removeOwnCommunityCard`, G-556), which keeps it without the
  author's name. That function counts additions and votes among «others use it».
- A card archived by the validators leaves everyone else's review (the scope reads only proposed and validated cards);
  if its author then trashes it or deletes the account, the others' orphaned review rows of it go with it. They were
  already out of every queue; the export taken before keeps them.
- The trash keeps a card's decisions (`CARD_PAYLOAD`, `restoreCards`, a course's `moduleRows`) as it keeps its anchors.

### 4.4c Names on cards proposed under v1

The v1 notice did not say the author's name would be shown, and until now no screen showed it. A card proposed
under v1 is shown with «autore non indicato» until its author proposes it again under v2 (after a withdrawal): the
name is shown only for a proposal made under v2 or later. Accepting v2 for another card does not name the author of
the cards proposed before.

### 4.5 Proposing

`POST /proponi` gains `senzaDatiPersonali: true`, required (400 without it), stored in `senza_dati_personali_il`. The
text acceptance (v2) is asked once per person and version, as today; the box is ticked on every proposal.

### 4.6 Review

`reviewScope` gains a branch: the cards in `lingo_schede_aggiunte` for the person, in `PROPOSTA_COMMUNITY` or
`VALIDATA`, not hidden. The community's validated branch excludes hidden cards too; one's own branch does not (the
author still studies their own hidden card).

`POST /api/lingo/srs/revisioni` gains `risposta` for the new formats: `{ vero: boolean }` or `{ lacune: string[] }`.
The server decides `esatta` (§5) and enforces the grade: wrong → the grade is 1 («Di nuovo») whatever was sent;
right → the sent grade must be 2–4 (400 on 1). A true/false or fill-in-the-blank grade without `risposta`, or with
the wrong shape or number of gaps, is a 400; a question-and-answer grade with `risposta` is a 400 too.

The short lessons (`lingo/lessons.ts`) pair a question with its answer: they take question-and-answer cards only.

### 4.7 Moderation

The Forum's moderators, the Forum's reasons and log, in a queue of the cards' own beside the glosse's (the glosse's
screen keeps reading what it reads):
- `GET /api/moderation/card-reports?status=pending|resolved|dismissed`: one group per reported card, oldest first,
  with the card whole (hidden or not), each report's reason, details and copy, never the reporter; a subject's
  moderators see their subject's cards, a card gone for good is the whole Community's moderators'.
- `POST /api/moderation/card-reports/:cardId/resolve { action: hide|dismiss, category?, reason }`: one decision
  closes the card's pending reports; a card gone for good can only be dismissed.
- `PATCH /api/moderation/cards/:cardId { hidden, category?, reason }`: hide a public or reported card, or show a
  hidden one again («mostra di nuovo»); never a private draft nobody reported; the answer carries the text only
  of a public card.
Every act is logged in `forum_moderation_log` as `card`. The Forum's notifications are tied to a glossa (`thread_id` is
required), so this round sends none: the author sees «Nascosta dai moderatori» and the reason on the card in «Le mie
schede». Appeals (`forum_appeals`) are tied to a glossa and are not offered for cards in this round. Retention: the
copy of a reported card goes 90 days after the report is closed, its details and the moderator's note after 12
months, as the Forum's (`forum/sweep.ts`).

### 4.8 Accounts

- Deletion: votes and additions go with the account (CASCADE); reports keep their row without the reporter; cards
  follow the current rule (personal ones deleted, community ones kept without the author).
- Export («Esporta tutto», `GET /auth/export`): the person's votes, reports (without others' data) and additions;
  the cards' decisions and the reviews' `esatta`.
- «Togli i miei contributi»: unchanged for cards (`removeOwnCommunityCard`).

### 4.9 Privacy notice

The informativa (§4, «Il Forum dopo la cancellazione dell'account») names the cards of Learn next to the Forum and
the glosse, for what stays after deletion and the CC BY 4.0 licence; its retention table adds «Learn: copia della
scheda segnalata — 90 giorni dalla chiusura della segnalazione». Both copies change together: the web's
`app/src/content/privacy/informativa.md` and the core's `docs/privacy/informativa-web.md`. The notice already says CC BY 4.0 for the Forum, which the new
`CONTRIBUTO_COMMUNITY` version now matches.

## 5. The review of the new formats

FSRS needs a grade 1–4 after each card. For question-and-answer the person grades themself, as today. For the two
new formats the answer can be checked, so the check decides part of the grade:

- **True/false.** Two buttons, «Vero» and «Falso». Wrong: the card shows the right answer and the reason, and the
  grade is 1, «Di nuovo» (a lapse). Right: the reason is shown and the person picks «Difficile», «Bene» or «Facile»
  (how sure they were); «Di nuovo» is not offered. The courses' mastery reads `rating >= 3`
  (`courseProgress.ts`), as for question-and-answer: a right answer marked «Difficile» is not yet mastered. A guess right by chance is common with two options: the person
  says it with «Difficile».
- **Fill-in-the-blank.** One field per gap. A gap is right when the answer equals one alternative after: Unicode
  NFC, lower case, spaces collapsed and trimmed, final punctuation dropped. Accents count («e» is not «è»). All gaps
  right → «Difficile/Bene/Facile» as above; any gap wrong → grade 1, with each gap marked right or wrong and the full
  text shown.
- The intervals shown on the buttons come from the same `previewIntervals`; the streak, the missions and the XP read
  the grade as today, so nothing downstream changes. `esatta` is stored for later statistics only.

## 6. Web (lexcraft-web, `components/features/studia`)

- **Sidebar of Learn:** a new entry «Schede della comunità» (`/learn/comunita`).
- **The public page:** filters (subject, format, state, search), cards with the state chip («Proposta»,
  «Validata»), the author's name, the score with «utile / non utile», «Aggiungi al mio ripasso» / «Nel mio ripasso»,
  «Segnala» (the Forum's report dialog), and the licence in small print. Empty state: an invitation to write one.
- **The card form:** a format selector; true/false shows a «Vero / Falso» choice; fill-in-the-blank shows how to
  write `[[...]]` and a live preview of the gaps; the norm field becomes optional; a field for decisions.
- **The proposal dialog:** the v2 text and the box «La scheda non contiene dati personali di clienti o di terzi»;
  «Pubblica» stays disabled until both are ticked.
- **The review session:** true/false and fill-in-the-blank as in §5.
- **The validators' queue:** the score and the open reports beside each card.
- **The Forum's moderation queue:** the `card` kind.
- Every screen at 390 px and in the dark theme; Pietra's components and tokens.

## 7. Not in this round

Discussions (glosse) on a card; following an author; public decks; citex inside a card's text; RLCF weighting of the
votes; XP for community votes; the MCP tools' description of the new fields (lexcraft-mcp, a follow-up PR once the
core is released).

## 8. Risks

- **Personal data.** A «caso applicativo» can carry the facts of a real matter. The box and reports are what the
  owner chose; the notice says it plainly, and moderators can hide at once.
- **Vote brigading.** Votes do not change states and pay no XP; the unique key stops repeat votes.
- **Authorization (OWASP A01).** Every community route checks the card's state and hiding; voting and reporting are
  refused on one's own card where it makes no sense; the validator role is read from the database on each call.
  Tests for each refusal.
- **Rule 23.** Cards hold no source text: nothing here touches `article_text`.
