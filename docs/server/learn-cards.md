# Learn: cards, anchors, validation

## Card routes

**LingoLex card routes** (`routes/lingoCards.ts`, `/api/lingo/cards`; second-round
spec §6): `POST` (1–10 cards, at most 20 distinct anchor references a call,
anchors given in words and resolved by `lingo/anchors.ts` — the official
`urn:nir:…` as identity, `normaKey`/`articleId` derived in one place, the AKN
fingerprint from the part matched to the annex by article numbers, refused
when ambiguous; a card with an unverifiable anchor is refused, the others
created; always the author's draft, with the connected application that wrote
it in `created_by_client_id`/`_name`, answered as `origine: { clientName } | null`,
the client's id never), `GET /` and `GET /:id` (own cards only; the list
filters by `materia`, `stato`, `tipo`, `normaKey` — any anchor on the act —
`q` — 1–100 characters, in the institute or the question, case-insensitive —
and `origine=applicazione`, ordered `ordine=recenti` (default) or `materia`,
then institute, newest, id; for the session, `dovuteOggi=true` keeps the cards due by
today's Rome day, and each card carries the caller's `prossimoRipasso` — `YYYY-MM-DD`,
or null when never reviewed or no longer reviewable — while under an exchanged token the
field is absent and `dovuteOggi` answers 403: study state is not delegated surface;
`GET /:id` adds, for the user's session only, `approvazioni` and `rilievi` — the
«migliorabile» and «errata» reasons, never who gave them: a connected application gets the
card without them, since a reason may name someone),
`POST /:id/proponi` and `POST /:id/ritira` (session only; see Studia validation below),
`POST /trash` (personal states only, `PERSONAL_STATES`; the session and
exchanged tokens alike), and `PATCH /:id` for the session only (not in the
delegated table: a default-deny 403 for an exchanged token). The patch takes
one card in the shape of an element of `POST`'s `cards` and replaces its
fields and anchors whole: `lingo/planCards.ts` (shared with `POST`) checks
the references first — every one unreachable is a 503, an unverifiable one a
400 `{ detail, anchors }`, and the draft stays as it was — then one
transaction locks the row (`FOR UPDATE`) and re-reads author and state (404;
409 unless `BOZZA_PERSONALE`). It never touches `created_by_client_*`.
Postgres text cannot hold a NUL byte, which would reach it as a 500, so
`lingo/noNul.ts` `hasNoNul` refuses it first: a 400 on the strings of the query
(`q` here, `urn` on `/articolo`) and of the trash body (`cardIds`), a 404 on a
`:id` (`router.param`: a NUL names no card). Scopes
`lingo:cards:read` / `lingo:cards:write`; two points per reference, one of
the day's hundred per card. `lingo/serializeCard.ts` is the one answer shape.

## The cards of an article

**`GET /api/lingo/articolo?urn=`** (`routes/lingoArticolo.ts`, session only):
the user's non-archived cards anchored on the article (`comunita: false`,
`approvazioni: null`), then other people's `VALIDATA` ones (`comunita: true`,
`approvazioni` = the count of approvals; a card whose author is gone included),
at most 50, never another person's draft, proposal or archived card. The address is the reader's (`…urn:nir:…~art1453!vig=…`); the
identity is `anchorUrn`, the same cut that stores an anchor's `urn`, so
storage and lookup agree. An address with no `urn:` is a 400.

## Validation

**Studia validation** (spec `docs/superpowers/specs/2026-10-07-studia-cards-screens-design.md`
decisions 13–15, 19, 20, 22; every route session only, none in the delegated table).
`POST /api/lingo/cards/:id/proponi { accettoTestoId? }`: the author's draft → proposed, in one
transaction that locks the row and reads the current version of `PROPOSTA_SCHEDA`
(`lingo/texts.ts` `currentText`, `hasAccepted`). If the caller has not accepted it, the body
must name that version's id and the acceptance is stored with the proposal; otherwise 409
`{ detail, richiedeTesto }` with the current version, nothing written. The card records the
version in `propostaTestoId`. `POST /:id/ritira`: proposed → draft at any time, deleting the
card's votes and clearing `propostaTestoId`. `POST /:id/togli` (G-556, session only): the author
removes a validated or under-review card — deleted when nobody else uses it (no one else has it in
review, and it is in no course someone else wrote or follows) and answered `{ esito: "cancellata" }`,
otherwise its author becomes null and the answer is `{ esito: "senza_nome", detail }`; another state is
a 409, another person's card a 404; the card row is locked first
(`lingo/removeOwnContributions.ts`). `DELETE /api/lingo/validazione/:cardId/motivazione` (G-557,
session only): the validator erases the reason of their vote, the judgement stays; a remark whose
reason was erased reaches the card's author as `motivazione: ""`.

### The queue, the vote, the thresholds

`routes/lingoValidazione.ts`:
`GET /api/lingo/validazione/coda?materia=&limit=` (1–20) and `POST /api/lingo/validazione/:cardId
{ giudizio, motivazione? }` (reason 1–2,000 characters, required unless `APPROVATA`), for
validators only: `User.lingoValidatore`, set by an administrator through `PUT /admin/users/:id`
and read from the database on every call (a validator demoted mid-queue is refused at the next
vote). The queue holds proposed cards not written by the caller (author-less ones included —
a null `autoreId` fails a bare `not`, hence the `OR`) and not yet voted on by them, oldest first.
The vote locks the card row, refuses one's own card (403), a second vote (409) and a card that
is no longer proposed (404), stores the vote and lets `lingo/validationRule.ts` decide the
state with the thresholds in force, read after the card's lock: **provisional** (to confirm
with the other developer), defaults 2 approvals and no «errata» validate, one «errata»
archives. The thresholds are stored (`lingo_impostazioni`, `lingo/validationSettings.ts`)
and set by an administrator in `routes/adminStudiaSoglie.ts` (`GET /api/admin/studia/soglie`,
`POST …/anteprima` for the counts a change would give, `PUT …` to save: 1–5 approvals, 1–3
«errata»; every change logged in `lingo_impostazioni_log`). Saving recomputes every
**proposed** card in one transaction; validated and archived cards never change. An archived card is its author's
alone (`PERSONAL_STATES`), so one whose author's account is gone is deleted in the vote's
transaction instead of archived (nobody could see or delete it); the answer still says
`ARCHIVIATA`.

### The texts to accept

`GET /api/lingo/testi/:chiave` gives
the current text to accept and whether the caller accepted it; `routes/adminStudiaTesti.ts`
(`GET`/`POST /api/admin/studia/testi[/:chiave]`, administrators only) lists every version and
saves a new one numbered above the highest (two at once: the unique index refuses the second,
409). A version is never updated or deleted: acceptances and cards point at it with
`RESTRICT`. Version 1 of each key is written by the migration that creates the key
(`20261019100000_lingo_validation` for `PROPOSTA_SCHEDA`, `20261024100001_merlt_privacy_notice` for
`INFORMATIVA_MERLT`, the MERL-T notice: a key added to the enum cannot be used in the transaction
that added it, hence the second migration). The MERL-T notice is accepted through the consent
route, not `LingoAccettazioneTesto`: a person answers it with a level. `GET /auth/me` and the login answer
carry `lingo_validatore`.

## The data

**LingoLex cards** (data layer): `LingoCard` and
`LingoCardAncora` (`lingo_cards`, `lingo_card_ancore`). `schemas/lingo/card.ts`
is the strict contract: one to ten anchors, a lower-case SHA-256 fingerprint,
at most one primary, and the caller cannot set state, score, author or id.
`is_primary` defaults to false in the database: the service is the only thing
that decides which anchor is the primary one.
`lingo/cards.ts` `createLingoCard(authorId, input, client?, origin?)` is one nested write that
starts the card as `BOZZA_PERSONALE`; `lingo/cardStates.ts` holds the
lifecycle (`canTransition`; proposed → draft is the withdrawal).
