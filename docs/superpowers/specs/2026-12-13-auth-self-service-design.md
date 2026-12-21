# Self-service sign-up and password recovery — Design

**Date:** 2026-12-13
**Status:** decided by the owner in August 2026 and confirmed on 13 December 2026 («sì procedi» to «registrazione con
conferma via email come deciso ad agosto; recupero della password; mittente Resend con noreply@lexcraft.it»)
**Replaces:** the design of 2026-09-10 (`feature/auth-self-service`, never merged, written before the repositories
were split and before the web moved to session cookies). Its decisions stand; what changed in the code since is below.

## Why now

LexCraft is online. Registration stops at an administrator's approval, and there is no way to recover a password:
only an administrator can reset one.

## Decisions (unchanged from August)

| # | Decision |
|---|---|
| D1 | Anyone with a confirmed email address can register. No allow-list, no invitations. |
| D2 | Manual approval survives as a switch, `REQUIRE_ADMIN_APPROVAL`, default off: closing sign-up again is a restart, not a release. |
| D3 | A reset ends every session of the account. |
| D5 | Built in the server, not on a managed identity provider (every model points at `User.id`). |
| D6 | Passwords stay; no login by mail link alone (the mail provider would sit on every sign-in). |
| D7 | Resend over its HTTP API with Node's `fetch`: no new package. Sender `LexCraft <noreply@lexcraft.it>`. |
| D8 | One token table for both links: `purpose`, `token_hash`, `expires_at`, `used_at`. |
| D9 | Only the token's SHA-256 is stored. |
| D10 | The confirmation mail is sent in both approval modes; the switch decides `isActive` only. |

Existing users who can sign in, or ever signed in, are confirmed by the migration (`is_verified = true where
is_active or last_login_at is not null`). An account that
cannot sign in today (waiting for an administrator, or disabled) stays as it is: **confirming an address never
activates an account**; `isActive` is decided by the registration (`!REQUIRE_ADMIN_APPROVAL`) and by an administrator.
The accounts that waited for approval before this release are approved from the admin page; their owners then confirm
the address (sign-in → «Invia di nuovo il link»). An account an administrator creates is confirmed at once (the
administrator vouches for it), and so is one an administrator resets.

## What changed since September, and how this design meets it

- **The web's session is a cookie** (`WebSession`, A.1). Ending sessions is deleting rows: a reset ends every web
  session and revokes every OAuth grant, as the administrator's reset already does. Signed tokens (Bearer: the e2e
  client, the desktop app's local server) have no row, so they carry `tv`, the account's `tokenVersion`, which a reset
  or a password change raises; `authenticate` and `refresh` refuse a token with another value or none. A Bearer token
  signed before this release is refused once.
- **Confirming signs in** the way sign-in does: a cookie for the web, the tokens for another client.
- **The scraping routes** already have their gate (`scrapeGate`, per address and per user) and the search without an
  account its limits (G-774). Nothing here changes them; September's Task 9 is not needed.
- **The client's address** reaches the server through the ingress (`trust proxy` `loopback, uniquelocal`); the
  limits below count by it.
- **Registration refused** an email or a username in use with one answer (`REGISTRATION_REFUSED`, G-520): acceptable
  while sign-up was closed, an oracle once it is open (with a free username, the refusal pointed at the email).

## The enumeration contract

`register`, `resend-verification` and `forgot-password` answer **the same, byte for byte**, whatever the address:
with an account or without, confirmed or not, a mail sent, held back by a brake, or failed. To keep the time of the
answer from telling them apart, `register` spends a password hash on every path, and the token's writes and the mail
happen after the answer has gone.

Their side effects must not tell either (the attack review of this round found two ways):

- **Signing in** to an address not confirmed answers 401 «Invalid credentials», as a wrong password: whoever has just
  registered an address chose its password, so a refusal of its own would say the address had no account before. The
  web offers «Invia di nuovo il link» under every refused sign-in.
- **A username** in use is said (400 `username_taken`: it is public in the Forum, and hiding it would make sign-up
  unusable), checked before anything about the email. A sign-up whose email already has an account **holds the
  username** it asked for (`username_holds`), as a new account would, so trying that username again says nothing about
  the email. Nothing frees a held username, nor one an unconfirmed account keeps, yet (a later round). When that
  round comes, the two are freed **after the same time**, or the moment a name comes free would tell whether the email
  had an account.

Addresses are trimmed and lower-cased at sign-up, and looked up without regard to case (an account made before keeps
its address as written) by `lower(email) =`, with an index on it: never by a case-blind `LIKE`, where `_` and `%`
match any character (the second review found `m_rio@…` reaching `mario@…`, a new key for the per-account limit at each
variant).

The owner of an address learns what happened through the address: registered again while unconfirmed, the link
comes again; registered again while confirmed, a mail «hai già un account» with a reset link.

## Nobody shares the account its owner confirms

Whoever registers an address first, with a password of their own, must not get into the account once its owner
confirms it (pre-hijacking). So **confirming asks for the account's password** (`verify-email {token, password}`; a
wrong one leaves the link usable), and registering an unconfirmed address again **sets the new password and
username** (the old username stays held): the owner keeps the name they chose, not one someone else registered the
address with. The confirmation writes only if the password is still the one it checked. Whoever
confirms knows the password the account has, and only the address's owner receives links. Someone who registers the
address again after its owner can make the owner's link ask for a password the owner does not know: a nuisance
bounded by the mail brakes, never an entry.

## The links

- 32 random bytes, hex; in the link's **fragment** (`/verify-email#token=…`, `/reset-password#token=…`), which no
  server receives: not in an access log, not in a Referer. The page reads it once and takes it off the address.
- Spent only by a submit on the page, never on opening it: a mail scanner that opens links does not use it up.
- Single use (`used_at`, set with the null guard in the write); purpose checked; 24 hours to confirm, 1 hour to reset.
- At most one live link per account and purpose: issuing one spends the earlier; a partial unique index holds it
  when two requests race.
- Every open link of an account is spent when its password changes, is reset (by its owner or an administrator), or
  an administrator disables it.

## Brakes

- Per account (whatever the caller's address): one mail of a kind a minute, five an hour (`issueToken` answers null;
  nothing is sent, the answer is the same).
- Per address: the three mail routes count every request, success included, 10 an hour (`rl:auth-mail-ip`); an IPv6
  address is counted by its /64. The failed-attempts limiter gives successes back and would never count a route that
  always succeeds.
- Everywhere: 300 mails **sent** an hour of each kind (`AUTH_MAILS_PER_HOUR`), past which a mail is dropped and logged
  while the answer stays the same: a flood from many addresses must not spend the provider's quota and the domain's
  reputation, nor stop sign-up for everyone (a cap on requests would). The budget is read before a link is issued, so
  a user's link already mailed stays valid when it is spent; a reset link goes only to a confirmed account (an
  unconfirmed one registers again with a new password), so fake sign-ups cannot spend the reset budget. The accepted
  residue: during a flood, real users get no mail of that kind until the hour turns; the log says
  `MAIL_BUDGET_SPENT`.
- The two link routes count their failures per address, 10 in 15 minutes, apart from the sign-in's count
  (`rl:auth-link-ip`), so a stale link clicked a few times never blocks its owner's sign-in.
- The five routes take a JSON body only (415): another site's plain form could post them from its visitors' browsers,
  as many addresses as it has visitors; JSON from another origin needs a preflight, which CORS refuses.

## Mail

`src/auth/mailer.ts`: `POST https://api.resend.com/emails`, 10-second timeout; a refusal is logged by status only.
Without `RESEND_API_KEY`: in development the mail, link included, is written to the log; in production the server
starts all the same and the three mail routes answer 503 `mail_unavailable` (a server that refused to boot would take
the whole app down for want of a mail key). The texts are Italian, plain text and simple HTML, and name no username.

| Variable | Default | |
|---|---|---|
| `RESEND_API_KEY` | none | in `infra/.env` on the host; compose passes it |
| `MAIL_FROM` | `LexCraft <noreply@lexcraft.it>` | |
| `APP_BASE_URL` | the first `ALLOWED_ORIGINS` entry (`PUBLIC_ORIGIN` in production) | the links' base |
| `REQUIRE_ADMIN_APPROVAL` | `false` | D2 |

The domain must be verified on Resend (region EU) with the SPF, DKIM and DMARC records it gives; until then Resend
delivers only to the account owner's own address. The existing SPF of the domain is extended, never duplicated.

## The web

`/verify-email` (the password, then «Conferma e accedi»), `/forgot-password`, `/reset-password`, public; «Password
dimenticata?» under the sign-in form; «Controlla la posta» after signing up and, under a refused sign-in, «Invia di
nuovo il link». A base to refine (Luca).

## Release

1. The domain verified on Resend, the key in `infra/.env`.
2. The migration runs before the server (the compose `migrate` service does).
3. Optionally first with `REQUIRE_ADMIN_APPROVAL=true` to try the mail with a throwaway address; then `false`.

## Not in this round

No CAPTCHA (the brakes are the defence), no 2FA, no change of email, no Forum moderation beyond what exists: open
sign-up means anyone confirmed can write in the Forum, and `REQUIRE_ADMIN_APPROVAL` is the way back.
