# Connecting the desktop app to a LexCraft online account (T201)

Status: built (core #974, web #269, app #52, T201). Written as a draft for the owner, 17 Dec 2026. The requests are the owner's («serve comunque un modo per connettere il
profilo locale a quello lexcraft web, per vedere le glosse della comunità»; «Mi piacevano i link a forum e learn») and
Luca's report (from the local profile to one's own account without losing the local data; offload the sources to
LexCraft's servers; recover the disk space of the local sources). The points marked **to decide** were decided and built with the same pull requests (the local sources' space:
`/api/local/sources/space` and `/api/local/sources/clear` in `apps/server/src/local/account.ts`).

## What connecting is, and what it is not

The app's profile is local and stays so: it opens without a password and never closes (lexcraft-web #242). Connecting a
LexCraft online account adds a token that the app's local server uses for what lives online: the community's glosse
and, if the lawyer chooses, the reading of the public sources. **No data of the practices goes online, and nothing
comes back into them**: the practices, the documents, the agenda and the accounting stay in the encrypted file on this
computer. So there is nothing to merge and no conflict between the two: the account is a window on what is online, not
a second copy of the lawyer's work. Disconnecting removes the token and nothing else. The connection's text says so:
«Le tue pratiche restano su questo computer».

In the beta everything online is free (G-801): what follows holds for every connected account, with no check of a plan.

## Today, and what is missing

The connection exists (the app's menu Impostazioni → «Accedi a LexCraft online…» / «Esci da LexCraft online»; the page's
`ConnectOnlinePanel`, shown only where a source search failed). What is missing:

1. **The glosse.** In «A margine» → «Glosse», every case without glosse (no account, an account without the glosse'
   scope, «glosse online» turned off at first start) gives the same answer, «Le glosse della comunità si leggono sul web
   di LexCraft.», and only the second offers a way in. The page cannot tell them apart: the local server's
   `GET /api/local/online` says whether the token reads the glosse, not what the lawyer chose.
2. **A place to connect.** Nothing in the page's own menus.
3. **First start.** After «Leggile online» the shell sends `glosse-online=on` and offers no connection.
4. **After connecting**, nothing says the sources may now be read online, nor that the local sources' data take space.
5. **Learn and the Forum** at the foot of the app's bar are there (web #196, in 0.4.1 and on develop) but only in a
   build with an online origin; a trial build without one hides them.

## Changes

### The local server (core)

- `GET /api/local/choices`: `{ sources: 'unset'|'local'|'online', glosse: 'unset'|'on'|'off' }`, the lawyer's choices,
  beside `GET /api/local/online` (which keeps its shape). Whether this build carries the scrapers is the shell's to know
  (it holds the program): it says it when the account is left (below).
- `POST /api/local/online/sign-out`: the shell is told (`LEXCRAFT_SIGN_OUT`) and signs out of LexCraft online only (its
  existing «Esci da LexCraft online»). The local profile is not touched.
- `POST /api/local/sources/mode` `{ mode: 'online'|'local' }`: the same as the shell's `sources-mode=` line, the lawyer's
  answer kept and announced (`LEXCRAFT_SOURCES_SETTINGS`), so the shell starts or stops the scrapers; answered once kept.
  `online` in a build without an origin is refused (409 `online_unavailable`).
- `POST /api/local/sources/choose`: the shell opens «Fonti e dati…» (`LEXCRAFT_SOURCES_CHOOSE`), where the glosse' choice
  is changed.
- `GET /api/local/sources/space` → `{ bytes }`: the size of the local sources' data (the data folder's `sources/`);
  `POST /api/local/sources/clear`: the shell is told (`LEXCRAFT_SOURCES_CLEAR`), stops the scrapers and removes that
  data. Allowed only while the sources are read online.

All behind the port's and the window's guards, writes with the web's header, as the existing routes.

### The shell (lexcraft-app)

- The three lines above: sign out; open «Fonti e dati…»; clear the local sources' data (scrapers stopped first; the
  folder renamed aside and removed, as the wipe does; never the app's own resources).
- First start: after «Leggile online», if no account is connected, one more dialog: «Per leggere le glosse collega il
  tuo account LexCraft. Le tue pratiche restano su questo computer.» → «Collega ora» / «Più tardi».
- Disconnecting while the sources are read online sets them back to the computer when this build carries the scrapers,
  and says so; a build without them says that the searches will ask to connect again.

### The page (lexcraft-web), in the app only

- **Glosse** in «A margine», by the state read from `/local/online`:
  - no online origin: as today;
  - «glosse online» off: «Hai scelto di non leggere le glosse della comunità.» → «Fonti e dati…»;
  - not connected: «Collega il tuo account LexCraft per vedere le glosse della comunità. Le tue pratiche restano su
    questo computer.» → «Collega»; once connected the glosse load;
  - connected without the glosse' scope: as today («Ricollega LexCraft per leggerle qui»).
  Writing a glossa stays on the web («Rispondere, votare e segnalare si fa sul web di LexCraft»): the request said «vedere
  e scrivere»; in the app they are read, and the link leads to the web to write.
- **The name's menu**: «Collega LexCraft online» when not connected, «Esci da LexCraft online» when connected (the second
  replaces nothing: «Esci» from the local profile no longer exists).
- **After connecting**, while the sources are read on the computer, a card on the search page, until dismissed: «Ora
  puoi leggere le fonti con LexCraft online: le ricerche non pesano più su questo computer.» → «Usa LexCraft online»; then,
  if the local sources' data take space, «Rimuovi i dati delle fonti locali e recupera N MB».

## The local sources' space (**to decide**)

Measured on 17 Dec: the scrapers' program (Python and its packages, about 256 MB) is inside the app's signed and
notarised bundle (`Resources/python`, `Resources/scrapers`): it cannot be removed without breaking the signature, so the
card never offers it. Their data (the sources' cache, `~/Library/Application Support/it.lexcraft.app/sources/`, 597 MB on
the owner's Mac) is outside the bundle and can go: that is what «recupera N MB» recovers. Removing the program too
would need it downloaded on demand into the data folder, outside the bundle: another architecture (its own signing and
checks), not built here.

## Verification

End to end, without a window where possible: the local server with an online origin pointing at a stand-in, the page
headless: connect, the glosse appear, disconnect, the local profile and a [PROVA] practice are still there. The real
window, on a trial build with an origin, with Alfred's go.

## Order of work

1. core: the routes and the state (`/local/online` extended), with tests.
2. lexcraft-app: the lines, the first start's offer, the sign-out back to the computer.
3. lexcraft-web: the glosse' lines, the name's menu, the card after connecting.
