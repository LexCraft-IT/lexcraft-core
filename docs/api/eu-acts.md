# EU acts: where the page comes from, recitals, consolidated texts (`services/visualex`)

## Where an EU act's page comes from

- `eurlex_scraper.py` reads the page; `eurlex_fetch.py` (where an
  EU act's page comes from: CELLAR first, by CELEX through the shared client — `source="cellar"`,
  the 303 followed by hand over https and re-checked against the allow-list — and EUR-Lex's site
  through Playwright second (where Playwright is not installed, CELLAR's answer stands), since eur-lex.europa.eu answers a server with an AWS WAF challenge,
  202 plus `x-amzn-waf-action` (`is_waf_challenge`); a page with no act's marker, `is_act_page`, is
  neither served nor kept; the URL the app holds and the copies' key stay EUR-Lex's; at most
  `BROWSER_SLOTS` (2) browsers at once per process; a call that finds none free within
  `BROWSER_WAIT_SECONDS` (20) raises a `NetworkError` (`status_code` 503) whose words say to retry:
  the reader sees them as the article's error, `/fetch_tree` as a 500; `tests/test_eurlex_browser_slots.py`)

## `/fetch_recitals`

- `/fetch_recitals` — every considerando of an EU act (`regolamento ue` /
  `direttiva ue`) in one call: `{recitals: [{number, text}], count, url}`.
  Routed by the ingress's `@legal` and Vite's proxy, behind the login
  (ADR-001), priced 1 point by the scrape gate (the default; spec
  `docs/superpowers/specs/2026-11-17-eu-recitals-design.md` §8).
  Reads the OJ page the tree already uses; a consolidated text has no
  preamble and answers an empty list. Normattiva acts get a 400. The text
  is a data contract like `article_text` (root rule 23, spec
  `2026-11-17-eu-recitals-design.md` §7): a paragraph's text nodes join with
  no space of ours, a footnote call (modern markup) goes with the whitespace
  before it, ASCII whitespace runs become one space, the no-break space stays;
  a legacy paragraph without «(N)» joins the recital before it with `\n` once
  the next recital arrives. `tests/test_recitals_text_frozen.py` holds each
  recital's projection (SHA-256 and length); it binds from the web's PR 4a of
  that plan. EU article text read from the Official Journal's markup has its
  own guard, `tests/test_eurlex_article_text_frozen.py`, binding now (the
  consolidated markup has none yet)

## Which source, which page

**Routing**: `NormaController.get_scraper_for_norma()` picks the source —
EUR-Lex for TUE/TFUE/CDFUE/Regolamento UE/Direttiva UE, Normattiva for Italian
state law.
EU acts come from the Official Journal page (fetched from CELLAR, else from EUR-Lex:
`eurlex_fetch`) unless the request names a
`celex_consolidated` (sector-0 CELEX, `02002L0058-20091219`): then the
tree, rubriche and article text are read from that consolidated page,
whose markup is different (`title-article-norm`, `modref` markers) and
handled by its own branch in `eurlex_scraper.py` / `treextractor.py`.
Consolidated texts carry no preamble — recitals always come from the OJ
page of the base act.

## The act's dates

- `eurlex_dates.py` (`eu_act_dates`) — an EU article's answer carries `eu_dates`: entry into force, application,
  transposition deadlines, end of validity, from CELLAR's SPARQL endpoint, for regulations and directives only
  (`3YYYY[RL]NNNN`). Best effort: a failure gives none, caches nothing and never fails the article.
