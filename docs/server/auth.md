# Sessions, sign-in, sign-up, rate limits, the scraping gate

## Rate limits

`src/middleware/rateLimiter.ts` — tiers: anonymous 100/min (by IP),
authenticated 300/min (by userId), writes 200/min; in the desktop app's local
mode 1500 and 1000, since the window and the AI applications share one user's
count there (each AI connection keeps its own 120). Every limiter comes from
`createLimiter`: `RateLimiterRedis` when `REDIS_ENABLED=true`, else in-memory
with a startup warning. On Redis, a store error (down, not ready; a Redis that hangs without erring is not covered, there is no command timeout) hands the
count to an in-memory limiter with the same limits (the insurance limiter),
so a limit holds per process; the fail-open branches are only a last resort.
The session check (`GET /api/auth/me`, G-484) has its own counter,
`SESSION_CHECK_POINTS` (600) a minute per user or address, mounted in `app.ts`
after `delegatedAuth` and before the general limiter, which it skips.
A route that costs far more than a request has a count of its own on top, `perUserLimit` (per user, an hour):
the assistant's questions (`/experts/query`, `/query/async`, `/refine`; `MERLT_QUESTIONS_PER_HOUR`, 60, each a
paid model call) and a case's uploads (`praticaFiles.ts`: a file, a version, an act as text;
`PRATICA_UPLOADS_PER_HOUR`, 120). Every route mounted after `globalRateLimiter` in `app.ts` is counted by it:
CodeQL's `js/missing-rate-limiting` does not recognise `rate-limiter-flexible` and flags them anyway.

## Failed sign-ins and password checks

`src/routes/auth.ts` — failed sign-ins and registrations: 5 per 15 minutes per
address (shared with the wrong passwords of `PUT /auth/change-password`,
`POST /auth/contributions/remove` and `DELETE /auth/account`); failed attempts on those three
(a wrong password, or any other refusal) per signed-in user (`rl:password-checks-user`, the
user's id): 10 an hour from any address, a count of its own, so it never blocks the owner's
sign-in; ending every session (`POST /auth/logout-all`) needs no password, and ends the
sessions the server holds (cookie sessions, #517); failed sign-ins per account (the SHA-256 of the
email as typed, trimmed and lower-cased, existing or not): 10 an hour from any
address; refreshes: 30 a minute per address. Counted on arrival (a burst is
held too) and given back on success. A refusal is 429 with `Retry-After`.
Someone who knows an email can block that sign-in for up to an hour: the
accepted price of stopping guesses spread over many addresses.

## Self-service sign-up and password recovery

**Self-service sign-up and password recovery** (spec `docs/superpowers/specs/2026-12-13-auth-self-service-design.md`).
Two flags, two meanings: `isVerified` is the address confirmed (by the mailed link), `isActive` an account that may
sign in; sign-in needs both. **Confirming never activates an account**: `isActive` comes from the registration
(`!REQUIRE_ADMIN_APPROVAL`, default off: the switch that closes sign-up again without a release) and from an
administrator; an account an administrator creates or resets is confirmed. Routes, all JSON only (415 otherwise:
another site's form must not post them): `POST /auth/register`, `/auth/resend-verification`, `/auth/forgot-password`
(**one answer, byte for byte, whatever the address**; token and mail after the answer, `mailTokenLater`), and their
side effects tell nothing either: a sign-in to an address not confirmed answers 401 «Invalid credentials» as a wrong
password, and a sign-up whose email has an account holds the username it asked for (`username_holds`) as a new
account would; a username in use (an account or a hold) is a 400 `username_taken`, checked before the email.

### The seats (G-874)

Sign-up is limited by seats, by the machine's load and by the day's mails; spec `2026-12-23-signup-seats-design`.
**Only a confirmed account takes a seat** (`src/auth/signupSeats.ts`): `withSeat` runs the confirmation under one advisory
lock, 403 `seats_full` without a seat, the link left usable. Never let an unconfirmed account count: false sign-ups would
hold seats, and the seats would tell who has an account. `refuseWhenClosed` answers 403 `signup_closed` at the door,
before `countFailedAttempts`, whose count sign-in shares; `GET /auth/signup-status` says `{ open, few }`, never the cause.
With no seat left another link is refused too, for every address. `limitDailySignups` (`routes/auth.ts`): 20 accepted
sign-ups a day from an address (`SIGNUPS_PER_ADDRESS_PER_DAY`), 40 from an IPv6 /64, 429 `signup_daily_limit`.
`hostLoad.ts` is the load with its delays (closes after five minutes over the limit, reopens after ten at 20 points under
it; no fresh measurement, no effect). Limits in `signup_settings`, set at `PUT /api/admin/signup`; empty, the default,
closes nothing. `POST /admin/users` is not held to them.

`mailQuota.ts` (`MAILS_PER_DAY`, 100 by default as Resend's free plan, 0 for none) splits the day: sign-ups 70%, links
10%, resets 20%. `register` takes its mail before it writes, for every address alike, and answers 503 `mail_quota` when
none is left; the other two are dropped and logged, never answered differently. A quota refusal of a sign-up's mail by Resend
stops every mail for an hour (never one of a reset's: it would tell that the account is there). Five resets a day per
account, on a plan with a daily limit. `signupMonitor.ts` measures the load every 30 s and sends the alerts on seats, load and mails
(`utils/ntfy.ts`, `ALERTS_NTFY_URL`, `ALERTS_NTFY_TOKEN`).

### Addresses, confirmation, reset

Addresses are lower-cased at sign-up and found without regard to case (`userByEmail`: exact, then `lower(email) =`
with the index `users_email_lower_idx`; **never Prisma's case-blind `equals`, an ILIKE where `_` is a wildcard**).
Registering an unconfirmed address again sets the new password and username (the old one held), and `POST /auth/verify-email {token, password}` checks it before spending the
link (a wrong one, 400 `wrong_password`, leaves it usable): whoever registered the address first cannot share the
account its owner confirms. It opens a session as a sign-in does, unless the account is not active
(`pending_approval: true`, no session). `POST /auth/reset-password {token, new_password}`: no session;
`tokenVersion` + 1, every web session ended, every OAuth grant revoked, every open link spent, as the
administrator's reset.

An administrator cannot take away their own rights, nor deactivate or delete their own account, from the administration
(`adminController.ts`, 400).

An account whose address nobody confirmed is deleted seven days after its sign-up, or after the last link it was sent
(`auth/unverifiedSweep.ts`, as the privacy notice says), never one made before self-service sign-up.

### Links and mail

The links live in `auth_tokens` (`src/auth/authTokens.ts`, the only writer): SHA-256 only,
single use, purpose checked, 24 h and 1 h, at most one live per account and purpose (a partial unique index in the
migration, which Prisma cannot express); a mail of one kind at most once a minute and five times an hour per
account (`issueToken` answers null: send nothing, answer the same); a password change, a reset and a deactivation
spend the open ones (`spendOpenTokens`). Mail through `src/auth/mailer.ts` (Resend's HTTP API with `fetch`,
`RESEND_API_KEY`, `MAIL_FROM`), the texts in `mailTemplates.ts`, the token in the link's fragment
(`/verify-email#token=`), the base `APP_BASE_URL` or the first `ALLOWED_ORIGINS` entry. Without the key: in
development the mail is logged, in production the three mail routes answer 503 `mail_unavailable` (never a crash at
boot). **A limiter that gives back successes does not limit a route that always succeeds**: the three mail routes
have their own count, every request, 10 an hour per address (an IPv6 address by its /64, `mailAddressKey`;
`rl:auth-mail-ip`), and at most 300 mails **sent** an hour of each kind from everyone (`AUTH_MAILS_PER_HOUR`; past
it nothing is issued, the user's earlier link stays valid, the log says `MAIL_BUDGET_SPENT`, the answer is
unchanged; a reset link goes only to a confirmed account), beside the failed-attempts
count of `register`; the two link routes count their failures apart from the sign-in's, 10 in 15 minutes per address
(`rl:auth-link-ip`). The desktop app's local mode refuses all five (`SIGN_IN_ROUTES`). Signed tokens (Bearer) carry
`tv`, the account's `tokenVersion`; `authenticate` and `refresh` refuse another value or none, and a password
change, the administrator's reset, `db:reset-admin` and the self-service reset raise it. Tests:
`tests/authSelfService.test.ts`, `tests/authEnumeration.test.ts` (the mailer mocked at module level, never through
`fetch`, which the suite's nock shim owns).

## Redis

`src/utils/redis.ts` — `getRedisClient()`, returns `null` when disabled;
connection errors go to the limiters' memory fallback.

## The web's session

**The web's session (A.1, step 1 of `docs/superpowers/specs/2026-11-16-web-session-cookies-design.md`).**
`src/auth/webSession.ts`: a session is a `WebSession` row (SHA-256 of the
secret, a coarse device label, no IP); the browser holds the secret in an
`HttpOnly; SameSite=Strict; Path=/` cookie, `__Host-vx_session` and `Secure`
when the first `ALLOWED_ORIGINS` entry is https (`SESSION_COOKIE_SECURE`
overrides), `vx_session` otherwise. 7 days idle, 30 at most
(`SESSION_IDLE_DAYS`, `SESSION_MAX_DAYS`); `lastUsedAt` written at most every
10 minutes; dead rows swept at most daily on a sign-in.
`middleware/webSession.ts`, mounted on `/api` before the ingress's login check
and the limiters, sets `req.user` and `req.webSessionId`; a Bearer token takes
precedence until the web has moved. Its `forgetDeadSession`, at `GET /api/auth/me`,
clears in the 401 a session cookie that opens no session (over, revoked), so the
browser stops sending it: the ingress never reads a request carrying one as
anonymous (G-774). Sign-in opens a session only for a request
with `X-VisuaLex-Client: web` (answering the user, no tokens), otherwise the
tokens as before. Routes: `POST /auth/logout`, `GET /auth/sessions`,
`DELETE /auth/sessions/:id`, `POST /auth/logout-all`. What ends sessions
(D3): one's own password change (all but the one in use), the
administrator's reset and `db:reset-admin` (all, and every OAuth grant
revoked), a deactivation (all), account deletion (cascade).

## Requests another site starts (CSRF)

`src/middleware/csrfGuard.ts` — on `/api` after `delegatedAuth`: a
POST/PUT/PATCH/DELETE that carries the session cookie or the web header must
carry `X-VisuaLex-Client: web` and, when an `Origin` is present, one in
`ALLOWED_ORIGINS` or the request's own host; otherwise **403**
`code: "csrf_refused"`. Exempt: exchanged tokens, `/api/merlt/internal/*`,
and (until step 3) a Bearer token or a request with neither cookie nor
header. The scraping gate applies the same rule to a cookie-authenticated
write named by `X-Forwarded-Method`. In tests, `authHeader` sends the cookie
and the header; `bearerHeader` the old JWT; `cookieOnly` the cookie alone.

## 401 only when the session is over

`src/middleware/auth.ts` — `authenticate` answers **401** only when the
session is over: no token, a token that does not verify, the wrong type, a
missing or disabled user. When it cannot read the user (the database is
unreachable) it answers **503**: the web client treats a 401 as "log out",
so a 401 there logs every open tab out at each database hiccup.
`tests/authUnavailable.test.ts` holds both sides.

## The scraping gate: `GET /api/auth/verify`

`src/middleware/scrapeGate.ts` — the handlers behind `GET /api/auth/verify`, the question
the production ingress (Caddy `forward_auth`) puts to the server before it lets a scraping
request through to the Python API. In order: a cap per address (`SCRAPE_IP_POINTS`, 1200 a
minute: a flood with no token stops here), the desktop app's sources token (G-659, `oauth.md`), the norms without a login, `authenticate`, the user's quota, then `204`.

### The norms without a login

The norms without a login (G-774: a request with no credential at all — no Authorization header, no session cookie, valid or not —
to a route of `ANONYMOUS_NORM_ROUTES`, the norms alone and not an act's tree or headings nor the stream, matched on
the path exactly as written, `anonymousPath`; per address (an IPv6 one by its /64, `addressKey`), an article opened
(`ANONYMOUS_READING_ROUTES`: `/fetch_article_text`, `/fetch_recitals`) is one reading per request — whatever range
of articles its body names, which the gate cannot see (`forward_auth` sends no body) — against
`SCRAPE_ANON_SHORT_POINTS` 60 in `SCRAPE_ANON_SHORT_WINDOW_SECONDS` 600 and `SCRAPE_ANON_DAY_POINTS` 300 a day —
«una lettura è un articolo aperto» —, any other request one against `SCRAPE_ANON_OTHER_SHORT_POINTS`
300 and `SCRAPE_ANON_OTHER_DAY_POINTS` 1500; then every such request together against `SCRAPE_ANON_GLOBAL_POINTS`
3000 in the short window; over any a `429` with `code: 'anonymous_limit'`; a limiter that fails shuts it, `503`;
`SCRAPE_ANON_SHORT_POINTS=0` turns it off; decisions, PDF, document analysis and MERL-T stay behind the login).

### Before the public opening

Before the site opens to the public (attack review of core #905): the address behind the ingress must be the
client's for IPv6 too (the docker-proxy); a reading without a login must be one article (the gate answers with a
header the ingress copies to the scrapers, after dropping any the client sent, and `fetch_article_text` refuses a
range or a list under it: `infra/`, to reserve). `/fetch_tree` and `/fetch_rubriche` accept from the
caller only the address of an act (`tools/sources.is_act_address`) and are not among `ANONYMOUS_NORM_ROUTES`: adding them is a
decision of its own.

### The user's quota

After `authenticate`, the user's quota (`SCRAPE_QUOTA_POINTS`, 300 points per `SCRAPE_QUOTA_WINDOW_SECONDS`, charged by the route
the ingress names in `X-Forwarded-Uri`: an export 20, a stream 3, a whole act 5, the
detailed health page 5, a decision lookup 2, a batch of norm readings
(`/parse_query_batch`, up to 200 strings) 3, a batch of link addresses (`/fetch_norm_links`,
up to 200 norms of 30 acts, which reaches Normattiva) 5, anything else 1), then `204`. A `401` or `429`
(with `Retry-After`) goes back to the browser as it is. Mounted **before** the general
limiter in `app.ts` on purpose: it has limits of its own, and reading many articles must
not spend the quota of every other call. Both caps count over
`SCRAPE_QUOTA_WINDOW_SECONDS`. Limiter errors fail open, authentication never does.

## Development mode

**Development mode**: `User.devModeAllowed` is set only by `PUT /admin/users/:id`
(`devModeAllowed`); revoking it writes `devMode: false` in the same update. The user's own
switch is `PUT /auth/dev-mode {enabled}`, a strict schema (an extra key is a 400, not
stripped), session-only (not among the delegated routes), 403 «Modalità sviluppo non
abilitata per questo account» without the permission; the check is part of the write
(`updateMany` with `devModeAllowed: true` in the `where`), so a revocation between
`authenticate` and the write cannot leave the mode on. The mode only hides surfaces in the
web app, it never grants a permission. `GET /auth/me`, the login and the switch answer with
one shape (`toMeResponse`) carrying `dev_mode_allowed` and `dev_mode`;
`tests/devMode.test.ts`.
