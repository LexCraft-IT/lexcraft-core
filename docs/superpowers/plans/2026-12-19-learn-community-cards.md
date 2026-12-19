# Plan: Learn, the community's cards (T209)

Spec: `docs/superpowers/specs/2026-12-19-learn-community-cards-design.md`. One migration, reserved:
`20261219130000_lingo_community_cards`. Core first, then web; each PR small, its own branch from `develop`, green CI and
an independent review before the merge. Learn is web only (G-776): nothing in lexcraft-app.

## Core

### C1 — data and formats (`feat/lingo-community-cards-data`)
1. Migration and `schema.prisma` (spec §3): enum `LingoCardFormato`; `lingo_cards.formato`, `vero`, `nascosta_il`,
   `nascosta_motivo`, `senza_dati_personali_il`; tables `lingo_card_sentenze`, `lingo_voti_comunita`,
   `lingo_segnalazioni_card` (no foreign key on the card), `lingo_schede_aggiunte`; `lingo_revisioni_srs.esatta`;
   CHECKs; new versions of `PROPOSTA_SCHEDA` and `CONTRIBUTO_COMMUNITY` numbered «highest + 1». Test: the migration applies on an empty throwaway Postgres and on one with v1 cards.
2. `lingo/cloze.ts`: parse `[[a|b]]` gaps, fill, normalise and compare answers. Unit tests first (TDD).
3. `schemas/lingo/card.ts` and `lingo/planCards.ts`: `formato`, `vero`, `sentenze`, anchors 0–10; decisions
   resolved with `resolveDecisionReferences`; `risposta` filled for fill-in-the-blank. Tests: every format rule, a
   card with no anchor, a decision not resolved, an MCP body without the new fields.
4. `lingo/cards.ts`, `serializeCard.ts`, `PATCH /:id`: write and read the new fields and the decisions; decisions
   count in `MAX_REFERENCES_PER_CALL` and in the delegated cost; the trash keeps and restores them; the lessons take
   question-and-answer cards only; the export carries them.
5. `POST /api/lingo/srs/revisioni`: `risposta`, `esatta`, the grade enforced (spec §4.6, §5). Tests: wrong → 1, right
   with 1 → 400, question-and-answer unchanged.

### C2 — community routes (`feat/lingo-community-cards-routes`)
1. `routes/lingoComunita.ts`: list and read (spec §4.2), vote, report, add/remove (§4.3); mounted at
   `/api/lingo/comunita`; the user's session only, none in the delegated table.
2. `reviewScope`: added cards, hidden cards out (§4.6); `votableWhere` and the queue: hidden out, score and reports in.
3. Others' data (§4.4b): `ritira` refused when others use the card; `removeOwnCommunityCard` counts additions and
   votes; names under v1 hidden (§4.4c); hidden cards out of `lingoArticolo`; daily limits.
4. `proponi`: `senzaDatiPersonali` required and stored; `ritira` clears it (§4.5).
5. Account: export of votes, reports, additions; deletion tests (§4.8).
6. Tests: each refusal (own card, hidden, private, second report, no session), ordering, pagination.

### C3 — moderation and notice (`feat/lingo-community-cards-moderation`)
1. `controllers/lingoModerationController.ts`, routes beside the glosse's in `routes/forumCommunity.ts` (spec §4.7):
   the cards' queue, resolve (hide or dismiss), «mostra di nuovo»; the log as `card`; retention in `forum/sweep.ts`.
2. `docs/privacy/informativa-web.md`: the cards of Learn in §2 and §4 (spec §4.9), word for word as the web's copy:
   its own pull request (core #1006, web #277), merged once both owners approve.

### C4 — the Forum's licence accepted (`feat/forum-licence-acceptance`, after the cards)
Alfred, 19 December: a licence written only in the notice is weak. Whoever publishes a glossa, a reply or a comment
accepts the current `CONTRIBUTO_COMMUNITY` once (the same versioned-text flow as the cards: 409 with `richiedeTesto`,
then the body names `accettoTestoId`), and the row stores `licence_text_id`. What was published before stays as it
is; at the author's next contribution the current version is asked. No new migration: the column and the texts exist.

## Web (lexcraft-web, after C1–C2 are on the stack the slice runs against)

### W1 — formats (`feat/learn-card-formats`)
Card form (format selector, true/false, gaps with preview, optional norm, decisions); review session (spec §5);
card detail. Tests of the form and of the review; 390 px and dark theme photographed with `scatti.py`.

### W2 — the public page (`feat/learn-community-page`)
`/learn/comunita` and its sidebar entry; vote, report (the Forum's dialog), add to review; the proposal dialog with
the v2 text and the box; the validators' queue with score and reports.

### W3 — moderation and notice (`feat/learn-community-moderation`)
A «Schede» tab in the Forum's moderation (the routes of spec §4.7: `/api/moderation/card-reports`,
`/api/moderation/cards/:cardId`); `app/src/content/privacy/informativa.md` goes with the core's copy (web #277).

### W4 — the Forum's licence (`feat/forum-licence-acceptance`)
The acceptance dialog (`AcceptTextDialog`, shared with the cards) before a first glossa, reply or comment under the
current version.

### Later (not this round)
lexcraft-mcp: the tools' description of `formato`, `vero`, `sentenze` (after the core release).
