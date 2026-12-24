# The server (`apps/server`)

Express, TypeScript and Prisma on PostgreSQL, port 3001. It holds what belongs to a person or to the community: accounts and sessions, study dossiers, notes and highlights, the Forum, Learn, the OAuth server for connected applications, and the gateway to MERL-T. The legal texts come from the [Python API](python_api_setup.md).

This page is the map. The rules are in `apps/server/CLAUDE.md`; the detail, by topic, in [`docs/server/`](../server/).

## Run it

`./start.sh` from the repository root starts it with everything else, creates its `.env` and applies the migrations ([setup.md](../setup.md)). By itself:

```bash
docker compose -f infra/compose.yml up -d --wait postgres redis
cd apps/server
npm ci
cp .env.example .env            # then set JWT_SECRET: openssl rand -base64 32
npm run prisma:generate
npx prisma migrate deploy
npm run dev                     # http://localhost:3001
```

It needs Node 24. Whatever reads or checks a source also needs the Python API on port 5000.

| Variable | Default | What it is |
|---|---|---|
| `DATABASE_URL` | none, required | in development, PostgreSQL on `localhost:5436` |
| `JWT_SECRET` | none, required | signs the tokens |
| `JWT_ACCESS_EXPIRY`, `JWT_REFRESH_EXPIRY` | `30m`, `7d` | how long the tokens last |
| `PORT` | `3001` | |
| `ALLOWED_ORIGINS` | `http://localhost:5173,http://localhost:3001` | the web's origins, separated by commas |
| `REDIS_ENABLED`, `REDIS_URL` | `false`, `redis://localhost:6379/0` | where the rate limits are counted; in memory when off |

The others (mail, OAuth, quotas, MERL-T) are in `.env.example`, each with its comment.

## Commands

| Command | What it does |
|---|---|
| `npm run dev` | the server, restarted at each change |
| `npm run build`, `npm start` | compile to `dist/`, run it |
| `npm test` | the suite, on a test database it creates and drops |
| `npm run test:local` | the desktop app's tests, on the encrypted local file (after `npm run local:generate`) |
| `npm run prisma:studio` | the database in a browser |
| `ADMIN_PASSWORD="<new>" npm run db:reset-admin` | a new password for the administrator (`ADMIN_EMAIL` when it is not the default one) |

A migration is written by hand, never generated on the development database ([server/database.md](../server/database.md)).

## Routes

The main groups. Everything is under `/api`, except the OAuth endpoints (`/oauth/*` and `/.well-known/oauth-authorization-server`).

| Routes | What they hold | Read |
|---|---|---|
| `/auth` | sign-up, confirmation, sign-in, sessions, password, the account's export and deletion | [auth](../server/auth.md), [account-data](../server/account-data.md) |
| `/oauth` | the user's connected applications | [oauth](../server/oauth.md), [connected-apps](../server/connected-apps.md) |
| `/dossiers`, `/trash` | study dossiers, their entries, what was deleted | [dossiers](../server/dossiers.md), [sources-in-dossiers](../server/sources-in-dossiers.md) |
| `/bookmarks`, `/folders`, `/highlights`, `/annotations`, `/history`, `/quick-norms`, `/custom-aliases` | the reader's own marks and lists | [reader-data](../server/reader-data.md) |
| `/article-discussions`, `/forum`, `/moderation` | the Forum's glosses and discussions | [forum-community](../server/forum-community.md) |
| `/shared-environments` | the dossiers published in the Forum | [forum-publishing](../server/forum-publishing.md) |
| `/lingo` | Learn: cards, review, courses, exam traces | [learn-cards](../server/learn-cards.md), [learn-review](../server/learn-review.md), [learn-courses](../server/learn-courses.md), [learn-traces](../server/learn-traces.md) |
| `/rassegne` | the Massimario's volumes, for a connected application | [server CLAUDE.md](../../apps/server/CLAUDE.md) |
| `/notifications`, `/feedback` | the user's notices, and the messages sent to the administrators | |
| `/tasks` | the planner | [tasks](../server/tasks.md) |
| `/merlt` | the gateway to MERL-T | [contract-matrix](../merlt/contract-matrix.md) |
| `/work` | the clients' practices, in the desktop app only | [work-core](../server/work-core.md) |
| `/admin` | what an administrator does: users, feedback, switches, moderation | the topic it belongs to |
| `/health`, `/health/detailed` | the server is up | [runtime-and-tests](../server/runtime-and-tests.md) |

## Authentication

- **The web** signs in with an `HttpOnly`, `SameSite=Strict` cookie; its writes carry the header `X-VisuaLex-Client: web`.
- **Other clients** get an access and a refresh token from `POST /api/auth/login` and send `Authorization: Bearer <token>`.
- **Sign-up** needs the address confirmed by a mailed link. With `REQUIRE_ADMIN_APPROVAL=true` an administrator activates the account too.
- **Passwords** are hashed with bcrypt, 10 rounds. They have at least 8 characters, with a lowercase letter, an uppercase one and a digit (`PASSWORD_RULE` in `src/utils/password.ts`). The first administrator is the exception: `db:seed` does not check `ADMIN_PASSWORD`, which `./start.sh --prod` generates.
- **401**, outside sign-in, means that the session is over. When the session or its user cannot be read the answer is 503.
- **Administrators** cannot remove their own rights, nor deactivate or delete their own account.

## Errors

An error is JSON with a sentence in `detail` and, where a client must act on it, a stable name in `error` (in `code` for a write refused as another site's, the limit without a login and most of the desktop app's local routes):

```json
{ "detail": "Error message" }
```

An unexpected error that reaches the error handler is logged by its kind and place, never with its message, which may quote what the user was saving.

## Schema

`prisma/schema.prisma` is PostgreSQL's schema; the desktop app's encrypted SQLite file has its own, generated from it (`npm run local:schema`). What goes and what stays when an account is deleted is in [account-data](../server/account-data.md).
