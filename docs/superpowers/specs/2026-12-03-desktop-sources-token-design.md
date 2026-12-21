# The desktop app reads the sources with the lawyer's account (G-659)

The desktop app's local server answers every source route with «serve la rete» in M1
(`src/local/sources.ts`). G-659 decides the first part of M3 (spec 2026-11-26-desktop-local-mode-design, «M3, the
account»): the app searches and reads the public sources through LexCraft's online server, with the lawyer's account.
This spec covers the core's side: one pull request, and nothing else in the core changes. The app's side
(lexcraft-app) follows it.

Owners' words, relayed by the orchestration:
- G-659: «vai con la A, l'indirizzo chiedilo a Irnerio».
- Guglielmo: «ok procedi». He also asked that each account show the app as connected, besides the MCP; that app and
  web activity can be told apart; that no search words be kept; and that practice data never reach our servers
  (G-621, G-644).

## What changes

### One client per device

The app registers itself with dynamic registration (RFC 7591), as MCP clients do:
- `software_id` is `it.lexcraft.app`;
- `client_name` names the device and its system, for instance «LexCraft — MacBook (macOS 27.2)».

It keeps its `client_id` and reuses it. Each device therefore has its own grant (grants are per user, client and
resource). Each grant is listed by name in «App collegate» with its last use, and revoked on its own. No migration is
needed.

A desktop registration accepts only `http://127.0.0.1` redirects, on any port and with no query. It refuses
`localhost`, `[::1]` and HTTPS. RFC 8252 §7.3 asks this of a native app.

### Two resources, kept apart

- **The sources' resource**: `OAUTH_SOURCES_RESOURCE`, by default `{issuer}/sources`.
  - Only a desktop client may ask for it, and only with the scope `sources:read`.
  - Asking for no scope implies that scope. Any other scope is refused (`invalid_scope`).
- **The MCP resource**: it stays the resource of every other client. A desktop client may not ask for it.
- `sources:read` is not in `scopes_supported`: a client that asks for every listed scope would otherwise be refused.

The `software_id` is the client's own word. Every client is public and nobody vouches for it. What protects the
account is the user's consent, which names the device, plus a redirect that can only land on the user's own computer.

### Tokens

- **Lifetimes.** A desktop access token lives ten minutes. Its refresh token lives 30 days and rotates at every use, as
  every refresh token does.
- **Replay.** A replayed refresh token revokes the whole grant (`exchangeRefresh`), except a retry within 30 s: the
  immediately previous refresh token, same client, grant and resource and no other scope, gets the same new pair
  again (the Security BCP's grace; a refresh that timed out after the server rotated would otherwise sign the lawyer
  out). The pair is held in the server's memory only, at most 1000 for 30 s each; a restart or a second instance falls
  back to revoking.
- **Signing out.** Revoking the desktop app's refresh token (RFC 7009, «Esci da LexCraft online») revokes the whole
  grant: the device leaves «App collegate». Codes stay single use,
  last 60 seconds, and are bound to client, redirect, PKCE S256 challenge and resource.

### One place the token is accepted

`desktopSourcesToken`, in `middleware/scrapeGate.ts`, at `GET /api/auth/verify`, the question the ingress asks before
a source request.
- **What it accepts.** A live token of the sources' resource with `sources:read`, whose grant is live and whose user is
  active. The user's quota then applies, as to anyone.
- **What it refuses.** A token of that shape that fails any of these checks gets a 401 there, so it never reaches
  `authenticate`.
- **Everywhere else.** `authenticate` reads only JWTs and `delegatedAuth` only exchanged tokens, so on every other route
  the token is what a made-up string is.
- **The MCP server.** Introspection calls the token inactive, and the token exchange refuses it as a subject.

### Telling clients apart, and data minimisation

- **Which client.** `req.authClient` records the kind of client that made a request: `web` (session cookie), `desktop`
  (sources token, at the gate only), `mcp` (exchanged token) or `token` (JWT bearer). Only the middleware that
  authenticated the request sets it; nothing in the request itself can.
- **What is kept.** Of a desktop connection the server keeps that it exists and when it was last used, written at most
  every five minutes. It never keeps what the device searched.
- **Logs.** The over-quota warning now logs the route without its query, so a search's words are never logged.

### Consent and «App collegate»

- **The consent page** receives `client.kind`: `desktop` or `mcp`.
- **The scope's words** say plainly what leaves the computer and what never does: «Cercare e leggere le fonti
  pubbliche (norme e sentenze) con il tuo account, dall'app LexCraft su questo computer: le parole che cerchi arrivano
  a LexCraft, come sul web; i dati delle tue pratiche restano sul computer».
- **«App collegate».** `GET /api/oauth/grants` gives each connection its `kind`. The web shows the two kinds apart in
  its own pull request.

### The glosse and the Community feed, read-only (glosse (b), G-677)

Guglielmo: «no io voglio le glosse anche nell'app», then, for the Forum's Community, «b» (G-677). The desktop app may
also ask for `community:read`, and only for reading what the community publishes:
- **Where it is accepted.** Four GET routes, `DESKTOP_COMMUNITY_READ` in `middleware/desktopToken.ts`:
  - `GET /api/article-discussions`, an article's discussions;
  - `GET /api/article-discussions/passages`, its passages';
  - `GET /api/article-discussions/feed`, the Forum's Community feed (G-677);
  - `GET /api/article-discussions/:threadId`, one discussion.

  They are checked by `desktopCommunityRead`, mounted in `app.ts` before the general limiter so that it counts per
  user. Express routes without regard to case, so `/FEED` is the same reading under the same scope.

  A write with the token, on the feed's path too, or any other route, gets what a made-up token gets. The route walk
  runs with both scopes and allows only these and `/api/auth/verify`.
- **Why it is safe.**
  - The glosse and the feed are what the community publishes for every signed-in member, not practice data.
  - Nothing can be written with the token.
  - The feed's own filters (`mine`, `participated`) read the account's own activity, as on the web.
- **Who gets it.** Only the desktop app, with the sources' resource and only beside `sources:read`; an MCP client
  asking for it gets `invalid_scope`.
- **The consent page** names it: «Leggere le glosse e le discussioni della comunità (solo lettura: dall'app non si
  pubblica nulla)». The scope is the same, so a connection made with it needs no new sign-in for the feed.
- **The local server** forwards the four readings to the online origin, GET only, the query rebuilt from its parsed
  pairs; every write stays the app's 503 «sezione online».
- **The gate** in front of the online server (Funnel) lets these four GET routes through, besides the sign-in's: the
  feed's, `GET /api/article-discussions/feed`, from the core release that carries G-677.

## Security points the review attacks

| Attack | Answer |
| --- | --- |
| PKCE downgrade (no challenge, `plain`) | The SDK's authorize handler requires S256. Tested. |
| A redirect off 127.0.0.1 or on another path | Registration refuses it, and authorize answers 400 without redirecting. Tested. |
| `state` replay | The app checks its own `state` once. The server returns the request's `state` once, with a single-use code. |
| A token taken from the local server's memory | It lives ten minutes and works only at the gate, within the quota. The refresh token stays in the shell and the keychain, never in the local server. Revoking the device stops it. |
| CSRF on consent | The decision is a cookie-authenticated write: it needs the web's header and origin (`csrfGuard`). Tested. |
| An MCP token at the gate, or a desktop token at MCP | Neither is accepted: the token's resource is checked at both ends. Tested. |
| Deletion given to the desktop app | Not offered on its consent page, dropped from a decision that asks for it, refused by `PATCH /api/oauth/grants/:id` (409). Tested. |
| The database does not answer at the gate | 503, as `authenticate` says; a failed «last used» write never refuses a search. |

## Tests

`tests/oauth/desktopSources.test.ts` covers:
- registration;
- the two resources;
- the PKCE downgrade and wrong redirects;
- the consent words, the kind and `state`;
- one connection per device and revoking each on its own;
- CSRF on the decision;
- the ten-minute token, rotation and the replay that revokes the grant;
- expiry;
- the gate's 204 and the throttled last use;
- MCP introspection and exchange;
- a walk of every route the app registers, checking that the token gets what a made-up token gets. The general,
  write and session-check limiters let everything through in that file, and a 429 fails the walk: every route is
  compared.
- no deletion for the desktop app, a wrong verifier and a replayed code, an MCP token at the gate, and the over-quota
  warning without the search's words.
