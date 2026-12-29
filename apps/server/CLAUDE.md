# Server — apps/server

Express + Prisma on Postgres: accounts and sessions, dossiers, the reader's notes, the Forum, Learn, the OAuth server
for connected applications, the MERL-T gateway. The same code, started from `src/local/main.ts` on an encrypted SQLite
file, is the desktop app's local server, where alone Work (`src/work/`, client practices) exists.

This file holds what every session here needs. The detail is in `docs/server/`: find your topic in the index below and
read its file before changing the area. MERL-T (routes, gates, consent, graph): `docs/merlt/claude-notes.md`.

When a topic file and the code disagree, fix the file in the same change. New detail goes in the topic file (or a
comment beside the code); this file takes only what every session in the area needs, and stays under 20 KB.

## Commands (in `apps/server`)

```bash
npm run build                          # tsc
npm test                               # the suite, on a test database it creates and drops; one file: npm test -- tests/x.test.ts
npm run test:local                     # Work's tests and the shared ones on the encrypted local file, no Postgres
npm run typecheck:work                 # src/work/, which the build's tsconfig leaves out
npx prisma migrate deploy              # apply migrations; then npx prisma generate, npx prisma migrate status
npm run local:schema                   # after any change to schema.prisma or prisma/local/work.prisma
npm run local:migration -- <name>      # then this: the desktop app's migration
npm run build:local && npm run local:flow   # the desktop bundle, driven as the app's shell drives it
```

## Index

| When you touch | Read `docs/server/…` first | Constraints it details |
| --- | --- | --- |
| `prisma/`, a table, raw SQL, `src/lib/` | `database.md` | by-hand migrations, local twin, field classes |
| sign-in, sign-up and its seats, sessions, mail, rate limits, CSRF, `scrapeGate.ts`, development mode, `adminController.ts` (reset, deactivation) | `auth.md` | no enumeration, public opening, what ends sessions and grants |
| `src/oauth/`, CIMD, the desktop app's token | `oauth.md` | request forgery limits, consent wording |
| `delegatedRoutes.ts`, what MCP reaches, `src/trash/`, the Massimario | `connected-apps.md` | default deny, no deletion for good |
| dossiers, practices online, caps, notes, a case's act files | `dossiers.md` | practice gate, caps, encryption key |
| norms, recitals, decisions, measures as entries; `src/norms/` | `sources-in-dossiers.md` | copies pinned to `conventions/`, client names |
| an assistant's glosses and notes, `src/assistant/` | `assistant-glosses.md` | rule 23, consent version for notes |
| highlights, annotations, bookmarks, quick norms, saved norms, history | `reader-data.md` | rule 23, authorship, an assistant's rows left out (`createdByClientId: null`) |
| account export, deletion, «remove my contributions» | `account-data.md` | no other person's data |
| article discussions, shared passages, citex on them (`src/citex/`) | `reader-forum-citex.md` | forgetting a removed text |
| the Community: votes, profiles, roles, validation, appeals | `forum-community.md` | lock order, retention, anonymity |
| published dossiers, study import, environments | `forum-publishing.md` | allow-list on every read |
| Learn: cards, validation, texts to accept, the community's cards | `learn-cards.md` | text versions never changed |
| Learn: review, streak, progress, XP | `learn-review.md` | Rome days, one writer |
| Learn: courses, short lessons | `learn-courses.md` | hidden keys, lock order |
| Learn: exam traces, their import, the correction | `learn-traces.md` | provenance, hidden key |
| `/api/tasks` | `tasks.md` | titles may name a client |
| Work: API, events, alerts, impegni, typed events, one-time steps | `work-core.md` | versions, steps enabled with the routes |
| Work: subjects, parties, members | `work-people.md` | personal fields, names |
| Work: time, fees, quotes, collections | `work-accounting.md` | issued amounts never move |
| Work: documents, the editor's drafts, templates | `work-documents.md` | encrypted store, always a download |
| Work: the practice folder | `work-folder.md` | never over a lawyer's edit |
| Work: the Excel workbook, the firm's template | `work-excel.md` | formulas, bounds, one transaction |
| Work: «Esporta tutto», «Importa tutto» | `work-archive.md` | every table listed |
| `src/local/` | `local-server.md` | host, origin and cookie guards |
| `src/local/mcp*.ts`, the AI channel's files | `work-documents.md` | only by the lawyer's yes, one answer for every refusal |
| `src/local/community*.ts` | `oauth.md` | the window's port only, never queued or sent twice |
| `index.ts`, errors, health, `tests/`, the image, environment variables | `runtime-and-tests.md` | test database, secrets |

## Migrations and the database

- Write a migration by hand in `prisma/migrations/<timestamp>_<name>/migration.sql` and apply it with
  `npx prisma migrate deploy`. Never `prisma migrate dev` or `reset`: they can empty the
  database; the shared hook refuses them. Do not run `prisma format`.
- A new enum value cannot be used in the transaction that adds it: seed or compare it in a second migration.
- A change to `schema.prisma` runs `npm run local:schema`, then `npm run local:migration -- <name>`, in the same pull
  request. `prisma/local/schema.prisma` and `init.sql` are generated; `checks.sql` and `work.prisma` are by hand.
- A SQLite migration that rebuilds a table copies only the columns it knew. Two branches that rebuild the same table
  lose each other's data: the second to merge deletes its own local migration folder and generates it again.
- Every field of `Dossier`, `DossierItem`, `Task`, `Highlight`, `Annotation` and of the Work tables carries
  `/// class: …; mirror: …`, which says what may leave the computer: personal is `never` or `confirm`, free text is
  `pseudonymise`.
- Import `Prisma`, enums and model types from `src/lib/db.ts` and the client from `src/lib/prisma.ts`; no second
  `PrismaClient` under `src/`.
- SQL in what the desktop app also runs must be valid on Postgres and SQLite; row locks only through
  `src/lib/sqlDialect.ts`. SQLite takes 999 bound values a statement: long lists go through `src/work/chunks.ts`.
- Prisma's case-blind `equals` is an ILIKE, where `_` is a wildcard: to find an email or a name use `lower(x) =`.
- Nothing outside `src/local/`, `src/work/` and the tests imports `src/work/`; `app.ts` reaches it through
  `src/local/work.ts`.

## Security and access

- Every query is scoped to the caller (`userId`), nested ids included: another user's row is a 404, not a 403. An id
  that arrives in the body (a target dossier, a parent, an entry) is checked for ownership as the URL's.
- Adding a route to `src/oauth/delegatedRoutes.ts` is a security decision: any connected application can then reach
  it. The table is default deny; nothing in it updates, moves or deletes for good.
- Practices stay in the desktop app (G-800): online a dossier of kind `lavoro` is answered as missing everywhere. A
  new query that lists or targets dossiers, tasks, acts or trash uses `reachableDossiers` or
  `reachableFiled` (`middleware/practiceGate.ts`); the trash has its own `hiddenTrashEntries` (`trash/trash.ts`). Two
  exceptions: `GET /auth/export` keeps the practices (art. 15 GDPR) and the caps count them.
- Content that comes from someone else (the Forum, a proposal, an import) is rebuilt field by field from an allow-list
  at the write; what the Forum publishes, at every read too (`utils/publishedContent.ts`, `utils/suggestionEntries.ts`).
- `src/oauth/cimd/` fetches an address a stranger chose: each of its rules is a limit on request forgery, and loosening
  one is a security decision. Never `dns.lookup`, never a redirect followed.
- Sign-up, resend and forgotten password answer the same bytes whatever the address, and send mail after the answer. A
  limiter that gives back successes does not limit a route that always succeeds.
- `authenticate` answers 401 only when the session is over, 503 when it cannot tell: the web logs out on a 401.
- The rate limiters fail open on an error; authentication and the reading of norms without a login never do.
- Before the public opening (`middleware/scrapeGate.ts`, norms read without a login): the client's real address must
  reach the server for IPv6 too; the scrapers must refuse a range or a list of articles without a login, on a header
  the ingress sets after dropping the client's; `/fetch_tree` and `/fetch_rubriche` are behind the login, and
  adding them to `ANONYMOUS_NORM_ROUTES` is a decision of its own. Detail in `auth.md`.
- An answer key (exam trace, course item, lesson) is read only by an explicit `select` and answered only where the
  topic file says; a new column stays hidden until someone shows it.
- The words of the consent for publishing from the app (`oauth/communityConsent.ts`) need the owner's approval and a
  new version. Widening what `dossier:text` covers raises `TEXT_CONSENT_VERSION` (`oauth/config.ts`).
- `src/local/guards.ts` (exact Host, no foreign Origin, per-launch cookie) stands before every local route. The local
  server never logs a query, a body or the token. The AI channel gets a document's text, never its file, and never
  learns why an import was refused.
- A practice's document is always answered as a download (`attachment`, `nosniff`, `sandbox`), never rendered from its
  own markup. Uploaded bytes stay in the encrypted stores, never in the database.

## Privacy

- A title, a name, a note, an act may name a client. No error message echoes what was sent, and no log holds text, an
  address with its query, or a database error's message: use `describeUnexpectedError`, or `errorForLog`
  (`utils/errorForLog.ts`) for an error caught where it happened. Typed events
  (`src/work/activity.ts`) hold counts, error codes and closed values only.
- `GET /auth/export` gives what the user wrote or what is about them, never another person's id, name or text. A new
  table with personal data goes in the export and in the deletion, in the same change.
- An account is deleted only through `lingo/deleteUserAccount.ts`: deleting the user row by hand loses the community's
  contributions and skips the files and the MERL-T erasure.
- A path that writes, hides or removes a glossa or a reply also registers or forgets its text in citex, after the
  commit (`CitationEffects`). A forget is retried only in this process: one lost to a restart is not made up there,
  but by the nightly sweep (`citex/communitySweep.ts`), so a removed text may stay in the cache for up to a day.
- An authority's own title for a measure is never stored; the name of a Strasbourg case only as the source gives it,
  never as someone sent it (`withoutClientName`).
- Essays sent for correction never reach the server. The import of traces refuses a row without its provenance: the
  repository is public.

## Frozen texts and data that must not move

- Root rule 23: a highlight, a note, a gloss or a passage is pinned by `(startOffset, text)` in UTF-16 units. Only the
  user's own gesture moves one; the server never corrects it. `assistant/entryText.ts` ports the web's projection and
  must stay identical to it (`tests/assistant/`, `conventions/contract/anchors.json`).
- A text marked `text_source: "akn"` is neither compared, stored nor anchored to. A saved norm has changed only when
  `compareNormaSnapshots` says so.
- Kept in step with the web by hand: `passageLands` (`forum/passageCheck.ts`) with `locatePassage`,
  `schemas/decisionItem.ts` with `parseSentenzaContent`. `src/norms/` is pinned to `conventions/sources/`: change the
  golden file and every copy together.
- Append-only: `lingo_crediti_xp`, `lingo_revisioni_srs`, the versions of the texts to accept (acceptances point at
  them), the moderation log (its sweep only redacts).
- What a fee document was issued with is never recomputed, and its number is never reused.
- The practice folder never overwrites or deletes an editable file changed by hand; a file deleted there deletes
  nothing in Work.
- `PRATICA_FILES_KEY` has no rotation and is not in the backup: with another key the stored files cannot be read.

## Conventions and traps

- **Errors.** `schema.parse()` in the route, let it throw: `middleware/errorHandler.ts` alone decides the status. The
  answer is `{ detail, error? }`: `detail` a plain string shown to the user, `error` a stable name.
- **Mount order in `app.ts`.** The routers mounted on `/api` with no prefix call `router.use(authenticate)`, which then
  runs for every request that enters them. A prefixed or public route goes before them (code comments call this
  gotcha #1), and a prefixed one calls `router.use(authenticate)` itself: nothing after it will. `/api/auth/verify`, the OAuth endpoints, `/api/features` and `delegatedAuth` come before the general
  limiter on purpose.
- **`featureGate`** (`middleware/merlt/featureGate.ts`) filters by path: an unconditional 404 in front of one MERL-T
  router ends the fall-through for every router after it.
- **Locks.** Forum: the glossa, then the reply. Learn: cards, the day's row, the XP lock last; courses: course, user,
  enrolment. Tasks and dossiers: the dossier first. A new writer follows the order in its topic file, or it deadlocks.
- **Creating a dossier or an entry** calls `assertDossierRoom` first in its transaction, or the caps do not hold.
- **Answers have one serializer each** (`serializeDossier`, `serializeItem`, `lingo/serializeCard.ts`, `serializeTask`):
  add a field there, not in a route. For an exchanged token `serializeItem` withholds a note's content and a norm's
  text without the consent (`readsNotes`, `readsTexts`): a new field that carries either does the same
  (`assistant-glosses.md`).
- **Fire-and-forget.** `void f()` that rejects is only logged: catch it where it is fired. The sweeps a request runs
  are awaited: in the background they deadlock the suite. A timer started in `index.ts` is stopped in its `shutdown`.
- **A day is a Rome day** (`lingo/studyDay.ts`), never the server's date. In SQL: `(col AT TIME ZONE 'UTC') AT TIME
  ZONE 'Europe/Rome'`. A `DATE` goes through `dayToDate` / `dateToDay`.
- **NUL bytes** in a string make Postgres answer an error: `hasNoNul` on queries, ids and free text.
- **zod 4 counts code points**, the web and `.length` count UTF-16 units: `utils/utf16Length.ts`.
- **A one-time step of Work** (`work/upgrade/`) is enabled only in the change that stops the routes from writing what
  it reads, or later rows are never migrated.
- **URN version-marker mismatch.** The MERL-T graph keys a norm by the whole Normattiva address, wrapper included, with
  no version. `normalizeGraphUrn` cuts only `!vig=`, `!orig=…` and `@originale`; stripping the wrapper too makes every
  node unreachable: an empty graph and no error.
- **Gotcha #9** (`-bis` / ` bis`): the tree and the scraper spell an article's suffix differently;
  `services/merlt/eventMapper.ts` forwards the joined form (`~art2bis`), the graph's key: an event with another spelling
  never joins its node. The rule is in `services/visualex/CLAUDE.md`. Gotcha #21 in
  comments is the web's: a highlight taken from someone keeps `originalAuthorId` and `sourceSuggestionId` both.
- **Tests** run only through `npm test`: the setup refuses a database whose name lacks «test». It never reads a
  development `.env`, and the calls to citex and the passage check are off unless a test turns them on. A run killed
  leaves its database behind (`runtime-and-tests.md`).
- **Secrets.** No `.env*` enters the image. In production `DATABASE_URL` and the MERL-T secrets come from `infra/.env`;
  `OAUTH_DELEGATION_SECRET` must differ from `JWT_SECRET`.

## Look here before writing a new one

| Need | Use |
| --- | --- |
| an error with a status and a code | `AppError` (`middleware/errorHandler.ts`) |
| Italian validation, length limits | `forum/parseItalian.ts`, `utils/bodyLimits.ts`, `utils/validationMessage.ts` |
| a limit per user, per day, or on writes | `perUserLimit`, `createLimiter`, `chargeWrites` (`middleware/rateLimiter.ts`), `withDailyLimit` (`forum/limits.ts`) |
| a runtime switch | `isSwitchOn` (`assistant/switches.ts`; a missing row is off online) |
| calling the Python API | `postLegalApi` (`norms/resolveReference.ts`), `assistant/entryText.ts` for a text |
| resolving a source written in words | `norms/resolveReference.ts`, `norms/resolveDecisions.ts` |
| citing a source | `norms/citation.ts`, `norms/decisionCitation.ts` (`citeStoredItem`) |
| reading a decision's key | `readDecisionKey` (`norms/decisionKey.ts`) |
| the key of a mark on a measure | `readMeasureMarkKey`; what is stored beside it: `requireMarkContext` (`norms/markKeys.ts`) |
| finding a quotation in a text | `assistant/locateQuote.ts` |
| study dossiers from content | `services/studyImport.ts` |
| deleting with a way back | `trash/trash.ts` |
| an author's public name in the Forum | `readAuthors` (`forum/profiles.ts`), `userView` (`forum/views.ts`) |
| crediting XP | `settleMissions` (`lingo/missions.ts`), the only writer |
| a mailed link | `issueToken` (`auth/authTokens.ts`), `auth/mailer.ts` |
| in Work: transaction, log, clock, money, names | `inWork`, `logChanges` (`work/service/common.ts`), `workNow`, `work/money.ts`, `work/names.ts` |

Critical files, read whole before editing: `prisma/schema.prisma`, `src/lib/prisma.ts`, `src/app.ts` (mount order),
`src/oauth/delegatedRoutes.ts`, `controllers/dossierController.ts`, `controllers/authController.ts`.
