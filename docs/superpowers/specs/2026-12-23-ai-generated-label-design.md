# «Generata con l'IA» and the validation's numbers

Date: 23 December 2026. Status: **built** (core #1075, web #336, lexcraft-mcp #50); decided (the owner, word for word: «pubblichiamole tutte insieme, etichietta che segna
che sono AI Generated e i numeri della validazione»), about the newsroom's 150 cards of Learn.

## 1. The label
- A column the server decides, never the text: `lingo_cards.generata_con_ia`, `shared_environments.ai_generated`, both
  false by default. No route lets an author set or clear it. It stays after validation, an edit, the trash and a restore.
- `serialize` answers `generataConIa` on every read of a card: community, article, review, own cards, validators' queue,
  moderation, connected applications. The account export carries the column. A short lesson marks the exercise built on
  such a card.
- On screen: «Generata con l'IA»; on tap «Scritta con l'intelligenza artificiale e controllata sulle fonti. La validazione
  è di persone.» For a dossier the second sentence is left out: a dossier has no validation.
- **Not switched on:** labelling a card written through a connected application (`created_by_client_id`). It would change
  users' own cards, and an application is not always an AI that wrote the words. For the owner to decide.

## 2. The numbers
- `validazione: { favorevoli, soglia, migliorabili, errate }`: counts, never names; `soglia` is the stored threshold
  (`lingo_impostazioni`), read at each request.
- Words: «0 di 2 validazioni», «1 di 2 validazioni», «Validata · 3 favorevoli». Votes against are said beside them:
  «1 chiede di migliorarla», «1 la giudica errata». With today's threshold one «errata» archives the card, so the second
  shows only if an administrator raises it.
- They stand apart from the community's score, which keeps its own word and icon.
- **Not in the validators' queue.** A validator who reads «1 di 2» knows their vote decides, and one who reads an approval
  leans on it. The queue answers no counts at all; the label is there. A validator can still find the numbers on the public
  page: hiding them there from one person would be a rule nobody could see.

## 3. Published dossiers
Only an administrator sets the label (`PUT /api/admin/shared-environments/:id/ai-generated`). A copy published side by side keeps
it. A dossier taken into one's own does not: it is then the reader's working copy.

## 4. Publishing the newsroom's cards
`src/utils/importLingoCards.ts <file> --author <username> [--sign-as <name>] [--moderator <username>] [--no-personal-data] [--apply]`, a dry run without `--apply`.
- The checks of a normal proposal: the card's schema, every norm and decision resolved at its source (`planCards`), the
  current notice accepted by the author from the interface, the declaration on personal data (`--no-personal-data`). Only
  the daily limit does not apply. No XP is credited.
- `--sign-as 'LexCraft — Redazione'` (the owner's choice, 19 December) makes the author's Forum profile with the cards: the Forum's form refuses such a name, and is
  behind a switch that is off. The newsroom's AI dossiers show the same name (an administrator's, so marked); every other
  dossier keeps the username, since showing profiles there would tie people's names to what they published without it.
- All or nothing: every card is checked before one is written, in one transaction.
- A card's id derives from its key in the file, so a second run adds nothing.
- `sostituisce` names an old card (same subject and institute), `motivo` says why. It is hidden with a reason in the moderation log by the
  person given as `--moderator`, who must moderate that subject, in the same transaction as the new card and only with it.
- Every decision is printed as cited beside the label its source gives, and one whose court, formation,
  number or year differ refuses the file: a reference can resolve to another decision.
- Who signs never validates: the vote already refuses the author, administrators included (tested).
