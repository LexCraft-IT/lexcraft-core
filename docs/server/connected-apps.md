# What a connected application can reach: exchanged tokens, the trash, the Massimario

## Exchanged tokens: how the MCP server acts for a user

**Exchanged tokens: how the MCP server acts for a user** (spec section 5).
`grant_type=urn:ietf:params:oauth:grant-type:token-exchange` on
`/oauth/token` (`oauth/exchange.ts`), for `mcp-omnilex` only: the client's
access token becomes a two-minute HS256 JWT (audience the API, `act` =
`mcp-omnilex`, the grant, a scope within the subject's) signed with
`OAUTH_DELEGATION_SECRET`, which must differ from `JWT_SECRET`.
`middleware/delegated.ts` (`delegatedAuth`, on `/api` **before** the general
limiter, so the MCP server's calls count per user) recognises it by its
`act` claim, verifies it strictly, and holds it to `oauth/delegatedRoutes.ts`
— default deny: any route outside the table is 403, a missing scope 403
`insufficient_scope` — to a live grant and an active user, and to the daily
quota (points by route, `OAUTH_DAILY_POINTS`; and named daily counters,
`DELEGATED_COUNTERS`: 10 dossiers created, 100 notes, 20 deletions, 100
cards, 100 glosses proposed on passages (the counter `passage`), 200 pages of an entry's text, 3 courses, 40 modules and exams; an entry may also need a second
scope, `alsoScope`). A delegated POST must be JSON (415): the weight is read from the body
before the app's parsers run. A refused call (4xx/5xx) gives back its points
and the counter it spent; a route may give back part of both on a 200 (`res.locals.delegatedRefund`,
`res.locals.delegatedCounterRefund`).

### Study dossiers only; adding a route

**Study dossiers only** (T170, spec `2026-12-13-mcp-web-app-design.md`): a
delegated `POST /dossiers` whose `kind` is not `studio` is 403 `practice_in_app` (`PRACTICES_IN_APP`), a delegated
call under `/dossiers/:id` on a dossier of another kind is the route's own 404, and `listDossiers` lists only
`studio` to a delegated caller: the practices are the desktop app's, whose MCP reaches them through the local
channel. Then it sets `req.user` and `req.delegation`, and `authenticate` lets
the request through; nothing else sets `req.delegation`. **Adding a route to
the table is a security decision**: every entry is reachable by any MCP
client the user connected. None updates or moves, and none deletes for
good: the three trash routes (below) move rows to a trash only the user's
session restores or empties.
`GET /api/oauth/quota` reports what is left (`{ points, counters }`).

## The Massimario's volumes for a connected application

**The Massimario's volumes for a connected application** (`routes/rassegneVolumi.ts`, design
`docs/superpowers/specs/2026-12-12-massimario-volumes-design.md` §8; G-749): `POST /api/rassegne/volumi` `{}`,
`/api/rassegne/indice` `{volume}`, `/api/rassegne/capitolo` `{volume, sezione}` pass the Python API's three readings
on (`postLegalApi`), since the MCP server never reaches the Python API (D-037). Behind `authenticate`; the body a JSON
object holding only those whole numbers (else 400 `richiesta_non_valida`, nothing sent up); the API's answer as it
gives it, its 404 with its reason as `error`, 503 `rassegne_non_disponibili` for the store or the API down (and in
the desktop's local mode, which reaches no source). Delegated under `dossier:read`, one point a call, no counter.
Nothing of what is read is logged, no event recorded (G-748). Tests: `tests/rassegne/volumiRoutes.test.ts`.

## Deleting, and the trash

**Deleting through a connected application, and the trash** (second-round
spec §4.2–4.3). Scope `content:delete`: the consent page offers it apart and
unticked, `PATCH /api/oauth/grants/:id {canDelete}` switches it, and
introspection, the exchange and `delegatedAuth` read it **live from the
grant** (`effectiveScopes`), so switching it off stops a token exchanged
before; a deletion route also needs the read scope of what it deletes
(`readScope` in the delegated table). `trash/trash.ts` copies the rows into
`trash_entries` and deletes them in one transaction, the dossier row locked
(`FOR UPDATE`; for the cards, `trashLingoCards` locks the author's rows in id order,
so a `PATCH` in flight finishes before the payload is read and one that comes
after finds no card): `POST /dossiers/:id/trash {itemIds, taskCount}` (the entries the user
saw and the number of planner tasks the dialog told them, both required: a dossier that changed
answers 409; every dossier answer carries `task_count` for that dialog, a count and never a title), `/dossiers/:id/trash-items`,
`/lingo/cards/trash` — `/dossiers/:id/trash` is for exchanged tokens only; the
card trash and `trash-items` are open to the web app too (a session's `trash-items` takes
up to 5000 ids, an exchanged token's 1 to 50),

### The web app's own deletions

and so are the web app's own deletions: `DELETE /dossiers/:id` moves
the whole dossier there (owner, 13 October 2026, question 160: before, it was gone at
once), whatever it holds (`trashDossier` with no `seen`; its planner tasks go with it in the
payload, listed as `taskCount`, and come back on restore with their ids), answering
`{ trashId, itemCount, taskCount }` for the page's «Annulla»; `DELETE /dossiers/:id/items/:itemId`
moves that one entry (question 181, «ok come raccomandi»), answering
`{ trashId, moved, notFound }`, as `trash-items` does for a selection: one trash entry per action,
restored with the entries' ids, a note's `aboutItemId` and `createdBy`. Nothing the web app reaches
deletes an entry for good any more. A deletion by the user's session is stored with no client,
no name and no grant (`BY_THE_USER`, `DeletedBy` all null) and listed with
`byApplication: false`, while one through a connected application is
`byApplication: true` even when its name is unknown.

### Restoring

`GET /api/trash`,
`POST /api/trash/:id/restore {targetDossierId?}`, `DELETE /api/trash/:id` are the user's session's.
Restore brings every column back with the original ids — for a card, also the author's
review state and log (`LingoStatoRipasso`, `LingoRevisioneSRS`), which the card's deletion
would otherwise cascade away; an entry from before carries none and restores as it was; entries 30 days,
then swept (awaited, at most every ten minutes). A restore deletes its entry first and restores the
payload that deletion returns: one purged, swept or restored meanwhile is waited for and answers 404,
as a second restore does (two at once: 200 and 404); ids taken again (P2002) are a 409. A dossier's
restore locks its published copy before the entry, the order of the admin's withdraw and republish
(the copy, then the entry they rewrite), so the two never deadlock and a block written meanwhile
comes back with the dossier. Entries restored into a dossier lock it, their own or the one the user
picks: their own gone meanwhile answers the 409 that asks where, a picked one 404 `Dossier not found`. No route reachable by an
exchanged token deletes for good.
