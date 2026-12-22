# Account data: export, deletion, removing one's contributions

## Study cards when an account goes

The author is optional: when an account goes
(`deleteUserAccount`, used by `DELETE /auth/account` and by the administrator's
`DELETE /admin/users/:id`; never delete the user row by hand) the cards the
community has taken up (proposed, validated, to review) stay without an author,
and the person's drafts and archived cards are deleted with them, in one
transaction that locks the person's cards first, so a vote archiving one meanwhile
finishes before the states are read (plan, decision 14). Their votes outlive them, anonymous
(`LingoValidazioneCard.utenteId` `SET NULL`), as do the text versions they wrote
(`autoreId` `SET NULL`); their acceptances go. A card's votes go with the card: one
restored from the trash comes back without them.

## Removing everything written for others

Before leaving, the person can remove
everything they wrote for others at once (G-558): `POST /auth/contributions/remove { password }`,
session only, one transaction (`account/removeAllContributions.ts`) — their glosse, then their
replies and comments, newest first, by the author's own delete rule (`deleteOwnThreadIn`,
`deleteOwnCommentIn` in `controllers/communityController.ts`); the Forum validations they gave;
their proposed cards withdrawn; their validated or under-review cards by G-556; their votes' reasons
erased (G-557). It answers `{ glosse: {cancellate, svuotate}, risposte: {cancellate, svuotate},
validazioniForum, schede: {ritirate, cancellate, senzaNome}, motivazioni }`; a wrong password is a
400 and changes nothing.

## Study data in the export

`GET /auth/export` includes the user's cards
as `data.lingoCards`, their votes as `data.lingoValidazioni` (card id, verdict, reason, time)
and their acceptances as `data.lingoAccettazioni` (key, version, time). Review data is personal: `LingoStatoRipasso`
(`lingo_stato_ripasso`, one row per user and card, indexed by `(utente_id, due_at)`),
the append-only log `LingoRevisioneSRS` (`lingo_revisioni_srs`, kept to fit the weights
later) cascade from the user and from the card, `LingoPreferenzeStudio`
(`lingo_preferenze_studio`) from the user; the export carries the log as `data.lingoRipassi` (not the derived state)
and the preferences as `data.lingoPreferenze` (null when never saved), and the stored study days
as `data.lingoGiornate` (`giorno` as 'YYYY-MM-DD', with `voti` and `ripassiDovuti`); `LingoGiornataStudio` cascades from the user,
as do the XP credits (`data.lingoCreditiXp`: mission, period, day, points, kind of event, subject).

## Export and deletion

**Account data**: `GET /auth/export` (the user's data, minus password and
tokens; the MERL-T consent and its history as `data.merltConsenso` and
`data.merltConsensoStorico`, with the notice version of each choice) and
`DELETE /auth/account` (password re-checked; every relation to
`User` cascades, except the community's study cards and the Community's glosse,
replies and comments, which stay without an author, the reports and moderation
acts, which stay without their person, and the validators' votes and the text versions an administrator wrote,
which stay anonymous: see «Study cards when an account goes»). A person who ever gave MERL-T a
consent also gets an erasure request in MERL-T, written in the deletion's
transaction and retried until MERL-T confirms (`services/merlt/userData.ts`,
`docs/merlt/claude-notes.md`). Reached from the Settings modal. The export's
history rows include `decisionKey` (raw Prisma fields, as the rest of the export); its
discussion threads keep a release's time but not the releasing admin's id.

### Another person's data in the export

The export holds only what the user wrote or what is about them, never another
person's id, name or text (G-306): under a thread the others' replies are a
count, `repliesFromOthers` (the user's own replies are in `data.comments`); a
note, highlight, dossier, quick norm or alias taken from someone else carries
`fromAnotherUser: true` instead of `originalAuthorId`, and an archived
environment's content has its `originalAuthor`/`originalAuthorId` keys turned
into the same flag. Its `authorId`, `username`, `user_id`, `email` and the like
(`IDENTITY_KEYS` in `authController.ts`; case, `_` and `-` folded), at any depth,
stay only when they hold the user's own id, username or email (a person object,
`user`, `owner`, `suggester`, `reporter`, goes whole): an environment imported
by hand may be someone else's file. Persons are also read by shape
(`personKind`): an object whose own `id` is another user's, beside a name, goes
whole; an id beside `username`, `email`, `displayName`, `fullName` and the like,
or another user's id beside a name in an object with no `id` of its own, loses
its ids and names, whatever they are called; the user's own record stays, and so
does an object with the user's own id beside a name (`{ name, userId, folderId }`).
Any `originalAuthor…` key is the web's attribution and becomes `fromAnotherUser`
(never inside a search's `searchParams`: the row's own flag says it). Another user's
id or email (the export's ids and emails are looked up among the users) goes
under any key, or is covered by `[altro utente]` inside a longer text. Not
caught: a deleted user's id under a key no rule reads, and another user's
username under such a key (a bare word cannot be told from a username). Taken
too, in a file the user imported by hand: an `IDENTITY_KEYS` key that names no
user (a doctrine's `author`, a client's `email`, a source's `displayName`) unless
it holds the user's own identity, and the ids and names of an object that pairs a
`PERSON_KEYS` key with an id not the user's (`{ id: 'src-1', displayName: 'Gazzetta' }`
loses both), and a key that only starts like the attribution (`originalAuthority`
goes, and leaves a `fromAnotherUser`). A taken proposal's texts (a quick norm's `label`, an
alias's `expandTo` and `description`) travel as they are, like a taken note's
text: the user took them and may have changed them. A dossier entry's and a snapshot's `content`, and a quick
norm's or an alias's `searchParams` (a proposal's JSON, stored as it came), are
read the same way (a dossier imported from a link keeps a note entry as the
client sent it). An archived environment's `author`
travels only when it is the user's own username (a Forum download stored its
publisher's), else `null`. `tests/accountData.test.ts`, and
`tests/accountExport.otherUser.test.ts`: a second user touches the first one's
world everywhere (replies, votes, reports, suggestions taken, declined and
pending, a Forum download, Gymnasium votes and reviews, notifications) and the
whole serialized export must hold none of their id, username, email or text.

**The practices are in the export.** Online a dossier of kind `lavoro` is answered as missing (`dossiers.md`), but
`GET /auth/export` keeps it (art. 15 GDPR): do not filter this query with `reachableDossiers`.
