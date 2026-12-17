# Plan: citex over whole articles and decisions (T204, phase 2, first part)

Spec: `docs/superpowers/specs/2026-12-17-citex-everywhere-design.md` (§4, §7, §8, §9 items 1-3 and 5).
Each task is one pull request, with its tests, an independent review and green CI, in this order.
The contract moves first; the core and the web follow it.

## Task 1: the contract (lexcraft-contracts, minor)

`contract/citations.json` and its README section, additions only:

- **Surfaces** `article` (the whole `article_text`, notes included, from its first character) and
  `decision` (each block of a decision's `testo`: epigrafe, motivazione, dispositivo).
- **Fields served**:
  - `article_text_surface` beside `article_text_sha256`: `article` or `note`, the surface the reader
    asks with;
  - `testo_sha256` on a decision, an object with one fingerprint per block of `testo`.
- **Reason** `not_certain`: a reference citex deduced, held back by the threshold (§7): found, no link.
- **Examples**: one `article` item with a `context_act` link in the text's body; one `decision` item;
  one deduced span kept and one held back.
- The compat script classifies it as a minor; the core's pin moves with Task 2.

## Task 2: the core (services/visualex)

1. **Switches** (`tools/config.py`): `CITEX_SURFACES` takes `article` and `decision`;
   `CITEX_DEDUCED` (default on), so that citex is asked with `deduced: true`. The cache key gains the
   mode (`{engine}|{deduced}|{sha}`), so that readings made without the deduced references never
   answer for readings made with them.
2. **The article** (`service.mark`): with `article` on, the whole text is registered (start 0) and the
   answer carries `article_text_surface: "article"`; otherwise the notes, as today.
3. **Windows**: a region over `CITEX_MAX_CHARS` is read in windows cut at the last `\n` before the
   ceiling (or at the ceiling when a block has none), overlapping by one paragraph (up to 2,000
   characters), one after the other under the same lock; the spans are moved back by the window's
   start, and where two windows find the same words the first wins. The core's rules run once on the
   joined spans of the whole text. A second ceiling, `CITEX_MAX_TEXT_CHARS` (200,000), keeps `too_long`.
4. **Deduced references from citex** (`spans.keep_readable`, `_identity`): status `deduced` is kept.
   It is served as `deduced` (a link) when `model_agrees` is true or the rule is `same_article` or `ivi`,
   and the norm is read again with VisuaLex's tables; otherwise `unresolved, not_certain`. This lands
   in the same PR as the switch to `deduced: true`, never after it. The core's
   `context_act` is unchanged, and now runs over the whole text.
5. **Decisions** (`fetch_decision`): with `decision` on, each block of `testo` is registered and
   `testo_sha256` is added beside `testo`. A decision's context names no act: `context_act` gives
   nothing there. `Offsets` learns the blocks' edges (the decisions' projection strips each
   block), with a test against the web's `decisionProjection` cases.
6. **Tests**: `test_citex_spans.py` and the service tests: the article surface, windows (offsets in
   UTF-16 and projection across a cut, astral characters), the threshold, the cache key's mode, the
   decision blocks; the contract's examples read by the core's contract test.

## Task 3: the web, articles (lexcraft-web)

1. `citationSpansService` sends the surface the core named (`article_text_surface`), `note` when absent.
2. `citationMarks` accepts a region from 0: then citex's spans cover the whole text and the parser fills
   only what citex left, as in the notes today; `ArticleTabContent` stops wrapping the body with the
   parser alone when the region starts at 0.
3. **The deduced look** (answer 2 (a)): a deduced link has the class `citation-deduced` (a dashed
   underline, from the existing tokens, light and dark); the preview's line says the rule in words
   (`context_act`: «Il testo non nomina l'atto: è quello che stai leggendo.», and one line per citex
   rule). `not_certain` gets the `citation-open` mark with «Riferimento trovato: l'atto non è certo».
4. **Tests**: `citationSpans.contract.test.ts` on the new examples; `articleRender.test.ts` unchanged
   and green (rule 23); a browser pass at 390 px, light and dark, before and after photos.

## Task 4: the web, decisions

`DecisionReadingSurface` asks for the spans of each block by `testo_sha256` (surface `decision`) and
gives them to `renderDecisionHtml` as marks, the parsers filling what citex left. `decisionRender.test.ts`
stays green; the unmatched anchors stay listed (`UnmatchedAnchors`). Same browser pass.

## Afterwards (separate plans)

The night's reading beside the codes' cache and the edges file (with T195); the dossier reader and
Study Mode drawn as the main reader; glosses and discussions; the app by fingerprint; the local citex.

## Switching on

On the host, after the core's and the web's releases: `CITEX_SURFACES=note,article,decision` in
`infra/.env`. Turning it on is done by the orchestrating session; the queue is watched for a day before
the night's reading is added.
