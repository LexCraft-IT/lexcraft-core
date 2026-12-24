# Writing to the community from the desktop app's reader (T220)

Date: 22 December 2026. Status: **approved; the server (core #1035) and the web (#306) are merged, off until the app asks; the app's side is a draft (app #68)**. The owner, 22 December: on the consent's
text (§3.1–3.4), «Sì, così» (G-851); on the privacy notice (§3.5), «Sì, con l'ok di Luca» (G-852).
**The function is not released before Luca's yes**: the notice travels in a pull request of its own, merged only then.

The owner, 22 December (G-850): «Però queste micro-interazioni di forum le terrei anche nell'app (se l'utente connette
l'account web e acconsente all'inizio)».

For these actions only, this supersedes G-677 and D5 of `2026-12-21-decision-passages-design` (the app read the community
and wrote nothing). The Forum's pages stay on the web, and so do «Crea scheda» (Learn), editing and deleting.

## 1. What is built

In the app's reader, on norms and decisions: «Discuti con i colleghi», «Condividi il passaggio» (decisions), a reply, a
vote on a glossa or a reply, and the report of a glossa: what the web's reader panel does today, no more. They work when
(1) a LexCraft online account is connected and (2) the lawyer has given the permission of §3. Otherwise the button
publishes nothing: it says what is missing and leads there.

## 2. What exists (read on `develop` of the three repositories, 22 December)

| Piece | Today | Consequence |
| --- | --- | --- |
| Token (`oauth/config.ts`, shell `oauth.rs`) | the app holds `sources:read community:read`, 10 minutes | not enough: a new scope, `community:write` |
| Online routes (`middleware/desktopToken.ts`) | the app's token is accepted on four GET routes | a separate list for the writes |
| Local server (`local/sources.ts`, `local/online.ts`) | GET forwarded; every write answers 503 `online_section` | a separate forwarder for the writes |
| Consent page (`oauth/consent.ts`, web `ConnectPage.tsx`) | lists the scopes; `community:read` says «dall'app non si pubblica nulla»; an unticked box exists for deletion | the box is the model; that sentence changes |
| Licence CC BY 4.0 (`forum/licence.ts`) | asked once per account and version, with a 409 the page answers | works through the forwarder as it is |
| Forum profile (`requireWriter`) | a glossa may need the real name; refused with 403 and a code | the forwarder must pass that 403 on: today's quiet one turns every 403 into «sezione online» |
| Reader (`SelectionPopup`, `ArticleDiscussionPanel`) | `useInDesktopApp()` hides every write | «in the app» and «may write» become two questions |
| AI channel (`local/mcp.ts`) | closed lists of routes, none of the community's | stays so, with a test |

Four things the inventory found, which the build must handle:

1. **The note tool.** With the tool on «Glossa», the web opens the public composer and the app writes a personal note.
   If the app merely regained «Discuti», the same gesture would turn from private to public. In the app the note tool
   never opens the public composer: only the two menu entries, named for what they do, do.
2. **The composer cuts the passage at four lines.** «Only what is seen leaves» would be false for a longer one. In the
   app the passage is shown whole, scrolling inside its box.
3. **More leaves than the words on screen**: the norm's or decision's key, label, version and URN, the passage's
   position, the 32 characters before and after it, the fingerprint of the public text. All of the public source, none
   of the practice; the composer and the consent say so.
4. **Two identities.** The app's profile is local; what is published is signed by the online account. The composer
   says with which name.

## 3. The consent (approved, G-851: used word for word)

### 3.1 On the page «Collega questo computer a LexCraft»

A box of its own under «L'app potrà:», **never ticked in advance**. The connection works without it.

> ☐ **Voglio pubblicare nella comunità di LexCraft da questo computer**
>
> Mentre leggi una norma o una sentenza potrai pubblicare glosse, condividere passaggi, rispondere, votare e segnalare.
>
> - **Niente parte da solo.** Si pubblica solo quando premi tu il pulsante.
> - **Parte quello che vedi nel riquadro**: il passaggio, l'etichetta, la materia e le tue parole, con gli estremi della
>   norma o della sentenza e il punto esatto del testo. Pratiche, dossier, note personali, evidenziazioni e nomi dei
>   file restano su questo computer.
> - **Lo leggono gli altri utenti di LexCraft**, con il nome che usi nel Forum. Glosse, passaggi e risposte sono
>   pubblicati con licenza CC BY 4.0: altri possono riusarli citando la fonte.
> - **Non scrivere nomi o fatti che facciano riconoscere un cliente.** LexCraft non controlla le tue parole prima di
>   pubblicarle.
> - **L'IA collegata all'app non può pubblicare** con questo permesso.
>
> Puoi togliere il permesso quando vuoi, dalle Impostazioni dell'app. Quello che hai già pubblicato resta: lo modifichi
> o lo elimini dal sito.

### 3.2 In the app, at the first action, when something is missing

| Case | Words | Button |
| --- | --- | --- |
| No account connected | «Per pubblicare nella comunità collega il tuo account LexCraft. Le tue pratiche restano su questo computer.» | «Collega» |
| Connected, no permission | «Per pubblicare da questo computer serve il tuo permesso. Si dà una volta sola, nella pagina che si apre nel browser.» | «Continua nel browser» |
| Glosse online turned off | «Hai scelto di non leggere le glosse della comunità: per pubblicare devi prima riattivarle in Fonti e dati.» | «Fonti e dati…» |

The selected words are kept, and the composer opens on them when the lawyer comes back with the permission.

### 3.3 In the composer (app only)

Under the passage: «Pubblichi come **{nome}**. Con il passaggio partono gli estremi del testo e qualche parola prima e
dopo, per ritrovarlo.» Below it, always on screen while a glossa, a passage or a reply is written, whatever else is
known: «Non scrivere nomi o fatti che facciano riconoscere un cliente.» (the owner, 22 December). After publishing: «Pubblicata. Per modificarla o eliminarla: **Apri sul sito**.»

### 3.4 In Impostazioni → Dati e privacy (app only)

«**Pubblicare nella comunità da questo computer**: attivo / non attivo», with «Togli il permesso» or «Attiva» (which
opens the page of §3.1).

### 3.5 Texts that become false and change with it

- The label of `community:read`: «Leggere le glosse e le discussioni della comunità».
- The privacy notice, §9 (web copy and `docs/privacy/informativa-web.md`). **A change of substance: it needs the
  owner's and Luca's yes.** Proposed, after the bullet on the connected account (which today does not name the reading of
  the glosse either):
  > - **se leggi le glosse della comunità dall'app**: quando apri il pannello delle glosse, la norma o la sentenza che
  >   stai leggendo;
  > - **se dai il permesso di pubblicare dall'app** (è facoltativo): le glosse, i passaggi, le risposte, i voti e le
  >   segnalazioni che invii tu, con gli estremi del testo a cui si riferiscono. Valgono le regole del Forum delle
  >   sezioni precedenti. Il permesso si toglie dalle Impostazioni dell'app.

This permission is an authorisation of the app, not the legal basis of the processing: that stays the contract, as the
notice says today for the Forum.

## 4. How it works

**One consent, in one place.** It is the scope `community:write` on the online grant, given on the page of §3.1. The app
never records a yes of its own. An account already connected gets it only by going through that page again: a renewal
of the token never widens it.

**Online (core).**
- `community:write` joins `DESKTOP_SCOPES`; never listed in `scopes_supported`, never given to an MCP client. The
  request may ask for it; only the ticked box grants it, and going through the page unticked takes it away (as
  `content:delete`).
- `oauth_grants` gains `community_consent_version` and `community_consent_at`: which words were accepted, and when. An
  additive migration (`20261222110000_oauth_community_consent`).
- `desktopCommunityWrite`, on an exact list: `POST /article-discussions`, `…/:threadId/comments`, `…/:threadId/vote`,
  `…/:threadId/report`, `/article-discussion-comments/:commentId/vote`. It checks the scope on the token **and live on
  the grant**, so a withdrawal holds from the next call. Without it: 403 `community_write_required`. The per-address
  limit and the Forum's daily limits stay.
- `GET /api/article-discussions/writer`: the name the account signs with, and whether it may write a glossa or a reply,
  with the reason if not, so the lawyer learns it before writing.
- `POST /api/oauth/desktop/withdraw-community`, with the app's own token: takes away this scope only.

**The app's local server (core).**
- A router of its own for those five writes, mounted only on the window's port, behind its guards and the web's header.
  Never on the AI channel's listener nor on the core's internal one.
- The body is rebuilt from named fields (`BODY_FIELDS`), nested ones too: a field added later stays on the computer.
  The log keeps the route and the outcome, never ids, words or keys.
- 403 and 409 reach the page as they are (profile, licence, closed discussion).
- **No queue and no automatic resend.** Not sent (no network): «Non pubblicata: manca la rete. Il testo resta qui.»
  Sent with no answer: `outcome_unknown`; the page reads the list again and says whether the contribution is there. A
  blind retry could publish twice, or undo a vote.
- `GET /api/local/online` gains `publish`. «Togli il permesso» blocks the writes at once, offline too, and keeps the
  block in the encrypted file; it is lifted only once the online server has confirmed the withdrawal and a new consent
  has come.

**The shell (lexcraft-app).** `SCOPE` gains `community:write`. An online server that does not know it refuses the whole
sign-in, so **the core is released online before the app**.

**The page (lexcraft-web).** `glosse` in `config/surfaces.ts` stops being read-only in the app. `readOnly` splits in two;
the administrators' release of a quotation stays off in the app, where the local profile's role means nothing online. The
app lists the three most voted glosse: one's own, just published, shows as well. What is being written stays in memory
while the window is open, never on disk.

**Kept:** the glosse are asked for only when the panel opens (G-679, D4). With an account but no permission, pressing
«Discuti» sends nothing.

## 5. What this does not protect from

- **The lawyer's own words.** No check can tell that a glossa describes a client's case. The guard is the warning in the
  consent and, at every writing, in the composer (§3.3); a name detector would give a false sense of safety and is not proposed.
- **A program running as the same user** that takes the token from memory could write as the lawyer until the token
  expires (10 minutes). Before, it could only read. The scope is narrow, the daily limits hold, and the permission can be
  withdrawn from the web too, by removing the computer from «Applicazioni collegate».

## 6. Tests that must exist

The body leaving the computer equals the named fields, with a practice, a note and a file name planted in the request; no
write from the AI channel or the internal listener; a token without the scope, a withdrawn grant and an MCP token refused
on the five routes, and the app's token refused on every other write; the box unticked grants nothing, a renewal does
not widen; the note tool in the app never opens the composer; a long passage is whole in the box; no network keeps the
text and a lost answer never sends twice; nothing asked online before the panel opens.

## 7. Order of work, after the approval

1. core: scope, consent, migration, online routes, local forwarder. 2. web: consent page, reader, Impostazioni, privacy
notice. 3. app: the scope, then a try of the whole path on a build with [PROVA] data. Released online first, then the app.

## 8. Still open

Luca's yes to the notice of §3.5. He proposed «una funzione in un
posto solo», which this narrows: his objections, if any, come before the build.

Decided here unless he says otherwise: one permission for all the actions, votes included; editing and deleting stay on
the site.
