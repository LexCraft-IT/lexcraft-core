# The OAuth server: MCP clients, CIMD, the desktop app's token

## The authorization server

**The OAuth 2.1 authorization server** (MCP spike; spec
`docs/superpowers/specs/2026-10-02-mcp-spike-design.md`), `src/oauth/` and
`routes/oauth.ts`, mounted at the root **before** the general limiter and the
body parsers: `/.well-known/oauth-authorization-server`, `/oauth/register`,
`/oauth/authorize`, `/oauth/token`, `/oauth/revoke`, `/oauth/introspect`.
Built on the MCP SDK's handlers one by one (pinned 1.32.0), not its
`mcpAuthRouter`, whose metadata puts the endpoints at the root and knows no
token exchange; the metadata is ours (`oauth/metadata.ts`) and `iss` equals
its `issuer` character for character.

### Redirects

Every redirect `/oauth/authorize` sends to a client carries `iss`, errors
included (RFC 9207; a client of MCP 2026-07-28 rejects a response without it): the SDK's handler writes some
redirects by itself, without it, so `oauth/issRedirect.ts` sits in front of that handler and adds it to whatever is
redirected; the redirect to the consent page is not an authorization response and goes through `redirectToOwnPage`.
A redirect URI `oauth/redirectUri.ts` refuses is never followed: `refuseUnregisteredRedirect` (`oauth/authorize.ts`)
applies the rule before the SDK's handler and answers 400; a `client_id` or `redirect_uri` that is not one string
(a parameter given twice is an array) is refused there before anything is compared, and the rule itself compares
only a string. The SDK compares more loosely (the port free on a
loopback host over any scheme; a fragment and credentials not looked at) and, for a request of the wrong shape,
redirects by itself before `beginAuthorization` runs; that one checks again and answers, never throws (a throw from
the provider becomes a redirect too). The route's limit is the SDK's, taken out of its handler (`rateLimit: false`)
and put first, so that nothing reads the database before it (it therefore also counts what the SDK used to refuse
before counting: other methods, a body it cannot parse).

### Registration, consent, codes

Registration makes every client public
(no secret, whatever it asked) and accepts only loopback redirect URIs and
the `OAUTH_ALLOWED_REDIRECT_URIS` allow-list, at most five; on a loopback
address only the port may differ (`oauth/redirectUri.ts`). `/oauth/authorize`
never issues a code: it stores an `OAuthAuthorizationRequest` (ten minutes)
and redirects to the web consent page, so calling it twice is harmless. The
consent page uses `routes/oauthAccount.ts` (`/api/oauth`, user session): the
first user who opens a request claims it; the decision is single use and
issues a 60-second code bound to client, redirect, challenge and resource.
Codes and tokens are stored only as SHA-256.

### Tokens: rotation, replay, revocation

Access tokens last 8 hours,
refresh tokens 30 days and rotate; a replayed code revokes its chain, a
replayed refresh token the whole grant, except a retry within 30 s (`GRACE_MS` in `oauth/tokens.ts`, the Security
BCP's grace): the immediately previous refresh token, same client, grant and resource and no other scope, gets the
same new pair again, and only while that pair's refresh token is still current (one entry per chain, replaced at
each rotation: a token from two rotations back is a replay). Two presentations of one token at the same moment are
still a replay that revokes (finding 1b of the PR #53 review): the grace answers only a retry after the rotation. The pair is held in this process's memory only (at most
1000, each for 30 s); a restart or a second instance remembers nothing and revokes, the safe side. Revoking (RFC 7009) a desktop app's refresh token
revokes its whole grant, so signing out of the app removes the device from «App collegate»; an MCP client's still
takes its chain only. Introspection answers only the MCP
server's credential (`mcp-omnilex`, HTTP Basic, `OAUTH_MCP_CLIENT_SECRET`).

### The user's connected applications; housekeeping

`GET`/`DELETE /api/oauth/grants` list and revoke the user's connected
applications. `GET /api/oauth/connection` gives the «Collega un'app AI» page the MCP
address (`OAUTH_MCP_RESOURCE`; null in production when it is a loopback address, the
compose default of a stack without `MCP_PUBLIC_URL`) and every scope worded as the
consent page words it (`SCOPE_LABELS`); session only, like every `/api/oauth` route but
the quota. Housekeeping (`oauth/sweep.ts`) runs, awaited, on registration
at most every ten minutes: never fire-and-forget it, a background sweep
deadlocked the test suite's TRUNCATE (the suite now empties tables with DELETEs, which
take no table lock but still wait on the rows a write in flight holds, and can deadlock
with it; a write that commits after its table's DELETE leaves a row for the next test).

## CIMD clients

**CIMD clients** (MCP 2026-07-28; spec `docs/superpowers/specs/2026-12-05-mcp-2026-07-28-design.md` §5;
`src/oauth/cimd/`). A client may identify itself by the HTTPS address of its metadata document instead of
registering; the server fetches that address on a stranger's word, so **this is a server-side request forgery
surface, and every rule below is a limit on it: loosening one is a security decision.** Behind
`OAUTH_CIMD_ENABLED` (off unless `true`: off, such a client does not exist on `/oauth/authorize` and the metadata
says `client_id_metadata_document_supported: false`; clients already stored keep their grants). **Only
`/oauth/authorize` fetches** (the endpoint itself, not a path under it), in `cimdClients` (`resolver.ts`),
mounted after the route's limit and before anything looks the client up; the token and revocation endpoints read
the stored row, so a refresh never depends on the client's host. **Only listed hosts** (decision D2 (b), 21 Dec
2026): `OAUTH_CIMD_HOSTS`, exact names, default `DEFAULT_CIMD_HOSTS` in `config.ts` (Claude, VS Code, ChatGPT);
an identifier on another host is refused in `url.ts` before any fetch (`host_not_listed`), so nobody can spend
the fetches; `*` reads any public host (D2 (a)).
- *The identifier* (`url.ts`): `https`, no credentials, port, query or fragment, a path, a public DNS name (never
  an address in any notation, a single label, a special-use name, or one of this server's own hosts), at most 512
  characters, and written exactly as the parser writes it back.
- *The name's addresses* (`dns.ts`, `address.ts`): asked of the DNS from the event loop with a `Resolver`, both
  families, the name as it is with its final dot. **Never `dns.lookup`**: `getaddrinfo` runs on libuv's four
  threads and cannot be interrupted (a few names whose DNS never answers would stall file reads and the server's
  own connections), and it reads `/etc/hosts` and adds the network's search domains. The look-up is cancelled at
  the fetch's deadline. The name is refused unless **every** address is public (IPv4: every special-use block out;
  IPv6: only 2000::/3 less the blocks set apart inside it); a family that could not be asked leaves the name
  unresolved.
- *The fetch* (`fetch.ts`): the connection goes to the addresses just checked (the socket's `lookup` is pinned to
  them, and Node tries each in turn), with the name kept for TLS; no redirect is followed; `GET`, `Accept:
  application/json`, nothing of the user; only a 200 with a JSON media type, not encoded; 5 kB read, 5 seconds for
  everything; not at all when `NODE_TLS_REJECT_UNAUTHORIZED=0`; it never throws. Nothing else is ever fetched (no
  `logo_uri`, no `jwks_uri`).
- *The document* (`document.ts`): `client_id` exactly the address; one to five redirect URIs under
  `isRegistrableRedirectUri` (CIMD does not widen where a code may be sent); a name, required and cleaned; a public
  client (`none`), no secret, the authorization code flow; nothing else is kept, in particular not `software_id`,
  so a CIMD client is never the desktop app.
- *What is kept* (`resolver.ts`): what is accepted becomes an `oauth_clients` row whose id is the address (no
  migration), fresh for the document's `Cache-Control` `max-age` between 5 minutes and 24 hours; a failure is
  never kept as an answer. Storing a document runs the sweep (`sweepAtMostEvery`), as registration does: once
  clients prefer their document nobody registers, and nothing else would run it. A CIMD row with no grant and no
  request under way is swept after an hour (`sweep.ts`; it is a copy of a document read again at the next sign-in,
  and anyone who publishes documents can have rows made); a row is never deleted otherwise (its grants would go
  with it).
- *The limits*, counted in this process: one fetch for requests arriving together; at most 6 a minute towards one
  host and 30 in all; at most 3 a minute caused by one address for identifiers never accepted here; after a
  failure the same identifier is not fetched again for 30 seconds. They bound what a stranger can make the server
  do; they are also a lever to hold a client back, so **a client read well within the last 24 hours keeps signing
  in on its stored row when its document cannot be read now** (its host down, a limit met; the draft's §6.1), and
  is logged as `stale`. Not after its document was read and refused. What remains: sign-ins of clients never seen
  here can be held back by whoever spends the fetches.
- *The answers*: a document that cannot be read or is refused ends the request, 503 or 400, never a redirect to
  the client. The log has the host and the reason's code; the answer never says why a fetch was refused, and a
  name that resolves to an address that is not public is answered exactly as one that does not resolve (the
  difference would say which names exist on the network the server sits in).
- *The consent*: the request carries `client.idHost` (the document's host, null for a registered client) and
  `client.loopbackRedirect` (this request goes back to this computer); `GET /api/oauth/grants` carries `idHost`. A
  pending request whose redirect is no longer among the client's (its document changed meanwhile) can neither be
  shown nor approved (410). Client names are cleaned of every control and format character (`cleanClientName`).
- Tests script the DNS, the resolver and the connection (`tests/oauth/cimd/`; `dns.test.ts` runs a DNS server on
  the test machine): none reaches the network.

## The desktop app's token

**The desktop app's sources token** (G-659; spec
`docs/superpowers/specs/2026-12-03-desktop-sources-token-design.md`). The app registers one client per device
(RFC 7591, `software_id` `it.lexcraft.app`, a neutral `client_name`, «LexCraft — Mac», with no computer name and no
system version: G-679, D5; the lawyer may name the device on the consent page, `deviceName` in the decision, cleaned
as a registration's name and ignored for any other client), only with
`http://127.0.0.1` redirects. Its one resource is `OAUTH_SOURCES_RESOURCE` (default `{issuer}/sources`) and its one
scope `sources:read`; neither is offered to MCP clients, nor listed in `scopes_supported`, and the app may not ask
for the MCP resource. Its access token lives ten minutes (the refresh token rotates as every other). It is accepted
in two places, both read by `desktopToken` (`middleware/desktopToken.ts`) for one scope: `GET /api/auth/verify`
with `sources:read` (`desktopSourcesToken` in `middleware/scrapeGate.ts`), then the quota applies; and, with
`community:read` (G-659, glosse (b), asked by the app besides the sources), the community's readings
`GET /api/article-discussions`, `/passages`, `/feed` (G-677) and `/:threadId` (mounted in `app.ts`
before the general limiter, so it counts per user).

### Publishing in the community from the app

**Publishing** (G-850, spec
`docs/superpowers/specs/2026-12-22-app-community-writes-design.md`) is a third scope, `community:write`, on five POST
routes (`DESKTOP_COMMUNITY_WRITE`): granted only by the box of the consent page, whose words the owner approved one by
one (`oauth/communityConsent.ts`: a change needs a new approval and a new version), never merged from an earlier grant,
read live on the grant at each use (403 `community_write_required`), and given back by the app itself with
`POST /api/oauth/desktop/withdraw-community`. On the app's local server the writes have a door of their own
(`local/communityWrites.ts`, on the window's port only: never the AI channel's nor the internal listener's), which
sends the named fields of `WRITES` and nothing else, never queues and never sends twice; the withdrawal is kept there
too (`local/communityPermission.ts`). All of it exists only for a shell that sets `LEXCRAFT_COMMUNITY_WRITE=1`;
introspection calls it inactive and the token exchange refuses it.

### What the server keeps of a desktop connection

`tests/oauth/desktopSources.test.ts` walks every
route of the app and checks the token gets there what a made-up token gets. Of a desktop connection the server
keeps that it exists and its last use (written at most every five minutes), never what it searched; the over-quota
warning logs the route without its query. `req.authClient` says which kind of client made a request (`web`,
`desktop`, `mcp`, `token`), set only by the middleware that authenticated it. `GET /api/oauth/grants` gives each
connection its `kind` (`desktop` or `mcp`), and so does the consent request.
