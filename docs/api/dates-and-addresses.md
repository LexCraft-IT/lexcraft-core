# Dates of acts and the links of a filing (`services/visualex`)

## Acts cited by year

- `act_dates.py` — acts cited by year only → their full date, through Normattiva's
  resolver, verified by the page's title (type, year and number; State acts of nine
  kinds only, because the resolver answers a regional URN with the State's act of the
  same number), found dates cached a year. `complete_year` serves a search
  (see Date System), `lookup_year` the same with whether the year stood only because the
  source did not answer (`/fetch_norm_links`); `resolve_many` serves MERL-T (`/resolve_act_dates`).

- `text_op.py` — text parsing **and** date handling (see Date System)

## `/fetch_norm_links`

- `/fetch_norm_links` — the links of a filing (`docs/superpowers/specs/2026-10-31-document-hyperlinks-design.md`
  §3.1): `{"norms": [{act_type, act_number?, date?, article, annex?}], "pin_day"?}`, the readings the
  page holds (never a query string or a passage), 1 to 200 norms of at most 30 distinct acts, one
  article each, the body at most 48 KB (anything else a 400 that names the limit) →
  `{"results": [{href, reason}]}` in order, `href` only with `ok`. Each norm goes through
  `resolve_norm_address`, the address half of `create_norma_visitata_from_data` that both share,
  `strict`: the fetch keeps its guesses, the link refuses them. `date_incomplete` (the lookup ran
  and found no date for the act, so the year stood: the `-01-01` fallback is never looked up nor
  sent; a lookup the network failed or past its budget is `source_unavailable`, told apart by
  `act_dates.lookup_year` and `urngenerator.read_request_date`), `article_missing` (not in
  the part's index), `ambiguous_part` (in the body and an annex, or two annexes, and the norm names
  none; `annex` '' or a number is the user's choice), `source_unavailable` (an index, a lookup or
  EUR-Lex that does not answer, an existence left unknown: never the body by default, never the AKN
  index's answer, which has no parts), `not_linkable` (names no act, a range or a list, an address
  off the two hosts). The address is the text in force fixed to `pin_day` (`!vig=<day>`), today in
  Rome when absent (G-395; a later day is a 400); an EU act links its EUR-Lex page once its tree
  holds the article. A range or a list is refused before any request. The whole call has
  `LINKS_BATCH_BUDGET` = 20 s, the acts four at a time, each act's norms in turn; an act whose date
  or index did not come gives its other norms the same reason without asking again (a failure is
  not cached, and each retry would hold the shared client's queue toward Normattiva): what is not
  settled in time is `source_unavailable`. It logs the counts, the
  reasons and the duration, never a norm: every line on its path that names an act, an article or
  an address (`resolve_norm_address`, the existence check, `urngenerator`, `treextractor`,
  `act_dates.complete_year`, `eurlex_scraper.get_uri`, `eurlex_fetch`, `text_op.parse_article_input`, the shared client's
  warnings, which name the host only) is at debug, which the deployed app does not write
  (`tests/test_fetch_norm_links_logs.py` fakes the network under the shared client, reads an act
  with annexes, whose labels may name a code, and captures both kinds of record). Priced 5 points by the scrape gate; routed by the ingress's `@legal` and
  Vite's proxy, its own prefix on both

## `/resolve_act_dates`

- `POST /resolve_act_dates {"urns": [...]}` — internal (MERL-T): up to 20 year-only URNs (`urn:nir:stato:legge:1983;184`) → full URNs, through Normattiva's resolver; found dates cached a year. Only State acts of the nine kinds in
  `act_dates._TITLES` are resolved; any other URN, a page whose title is not that act's, a network failure and
  everything after the batch's first 120 s answer `null` for that act.

## The date system

## Date System

Two complementary paths, chosen by whether you need speed or truth.

**Backend** (`services/visualex/visualex_api/tools/urngenerator.py`):
- `complete_date_or_parse(date, act_type, act_number)` — **sync, approximate**.
  Year-only dates become `YYYY-01-01`. Used by `generate_urn` so URN generation
  never blocks on a lookup (the source convention's PR 3b is to stop writing it).
- `complete_request_date(act_type, date, act_number)` — **async**, the date a
  request names, as `create_norma_visitata_from_data` (both servers) builds the
  `Norma` with it. A year with a number goes to `act_dates.complete_year`: one
  request to Normattiva's resolver, the date read from the act's own title only
  when its type, year and number are the ones asked (cached a year). When the act
  cannot be told for certain (a kind outside `act_dates._TITLES`, a number that is
  not digits, another act's page, a failure, past `LOOKUP_BUDGET` = 15 s) the year
  stands: never another act's date. A full date is read into ISO for `legge`,
  `decreto legge`, `decreto legislativo`, `d.p.r.` and `regio decreto` (a malformed
  one is a 400) and passed on as given for the others.
- Until 9 October 2026 the year was completed by `complete_date`, which typed the
  act into the portal's search with Playwright and took the first hit without
  reading it: d.lgs. 231/2001 came back dated 2025-12-31, another act's day, and a
  failed lookup was a 500. A norm saved from that answer (a tab, a dossier item, a
  quick norm, a watched norm, an environment, a share link) keeps the wrong full
  date and sends it back, which skips the lookup; the date is also part of
  `buildItemKey`, so correcting it would orphan the notes made on it.

**Frontend** (`apps/web/app/src/utils/dateUtils.ts`):
- `parseItalianDate(dateStr)` — parses while preserving the original precision.
- `formatDateItalianLong(date)` — "7 agosto 1990". Use this for every displayed
  date; never `toLocaleDateString()`.

**The principle**: synthetic `YYYY-01-01` exists for URNs only. The UI shows the
precision the backend actually has — a year-only entry displays as a year, and
that is correct, not a bug to normalise away.

If date completion feels slow, you are probably calling `complete_request_date`
in a loop: each act it cannot find costs a request (a miss is not cached).
