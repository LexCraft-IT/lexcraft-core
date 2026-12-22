# citex: the citation spans (`services/visualex`)

## Surfaces, fingerprints and spans

- `citex/` — the citation spans of the public texts this service serves, read by citex, a model in a
  container of its own (`citex-service/1`). Off by default (`CITEX_ENABLED`): then no answer changes.
  On, the surfaces in `CITEX_SURFACES` (spec `docs/superpowers/specs/2026-12-17-citex-everywhere-design.md`):
  `note`, an article answer whose text holds «AGGIORNAMENTO (N)» notes carries `article_text_sha256` (a note
  outside the text, `testo_sha256`); `article`, every Normattiva article (never an EU one) carries the
  fingerprint of its whole text; `decision`, a decision found carries `testo_sha256`, one fingerprint per block
  of `testo`. `article_text_surface` says which, and a request whose surface is not the one the text was
  registered with is `disabled`. `POST /extract_citations_spans` gives the spans of a fingerprint: never of a
  text sent in (G-623). `service.py` reads a text once, when it is first asked for, in windows of
  `CITEX_MAX_CHARS` that overlap by up to `WINDOW_OVERLAP` and are cut at a line's end, one window at a time
  (so a note waits at most a window behind a long decision), up to `CITEX_MAX_TEXT_CHARS`; it keeps citex's
  raw answer in the `citex` cache per engine, mode and region (`|deduced|` when `CITEX_DEDUCED`, on by
  default); every failure is an item `status` the web answers with its own parser. citex's own deduced
  references are links only when its model agrees or the rule is `same_article` or `ivi`; otherwise
  `unresolved`, `not_certain`. A decision block's projection strips its ASCII edges, as the decisions'
  reader does (`Offsets(strip_edges=True)`). `spans.py` converts code
  points to UTF-16 and the rule-23 projection, reads each norm again with `identifies_act` and the
  codes table (not identified: no link), and holds the core's two rules. **The amending act**: the
  article of «La L. … ha disposto (con l'art. N)» goes to that act (`resolved`, `source: context`) when it
  is the sentence's subject (`_amending_acts`). **The act being read** (`context_act`): a bare article goes
  to it, never the article of the formula, one inside quotation marks, one whose own words name an act
  («33 del suddetto D.Lgs.», «del/della …» after it), or the agent of a change. Where it cannot tell, it leaves the reference
  to the reader. The shape is `conventions/contract/citations.json`; `tests/test_citex_spans.py`
  never runs the model. On Normattiva's notes there is one small
  comparison with the web's parser (30 notes, one reader's key, #863), not a blind measure: say so beside its figures.

## The community's texts

**`community`** (spec §5), the glosses and discussion messages: not served by this service but sent by the web's
server when it saves one, `POST /citations_register {text}` (a string of 1 to `CITEX_MAX_TEXT_CHARS`, else 400) →
`{sha256}`, `{sha256, status: "disabled"}` with nothing registered while the switch or the surface is off; the
reading starts in the background at once, through the same queue and lock. `POST /citations_forget {sha256}` →
`{forgotten}` deletes the entry and the text in memory, whatever the switch. Internal: the ingress's list and Vite's
proxy do not hold them (`test_citex_spans.py` reads the Caddyfile). The reading is kept under
`community|deduced|<sha256>` (`community|<sha256>` when `CITEX_DEDUCED` is off), **no engine id in the key**, as
`{engine, spans, text}`: the public text beside its spans, so a restart answers from the cache
(`_recalled`, put back only when its sha256 is the key) and an entry read by another engine is read again. A
user's text has its own slot in memory (`community|<sha256>`), apart from a served text with the same words. A text
forgotten while it is being read is not stored. No act is being read (context forced to `{surface: "community"}`).
The same words in two glosses share one entry: deleting one forgets it for both until the other is registered
again (the one-off command, or an edit). **The nightly comparison**, `POST /citations_community_keep
{sha256s, complete: true}` (internal, not routed by the ingress; `complete` must be true, a 400 otherwise, the list
may be empty and holds at most 200,000): the server's complete list of the fingerprints of the glosses and messages
that still exist and are public; every `community` entry whose fingerprint is not in it is deleted (either mode),
dropped from memory and marked forgotten → `{kept, forgotten}`, counts only (501 where the cache cannot be listed,
Redis). A file of the cache does not keep its key, so an entry is a user's text when its value holds a `text`
whose key, in either mode, hashes to the file's name (exact, and true of the entries written before they carried
`surface: "community"`; `PersistentCache.entries` reads the namespace one entry at a time, in a thread). What is
younger than `KEEP_GRACE` (an hour), and a text registered within it, is kept: the list is a moment older than they
are. Entries of the other surfaces are never touched. With it a forget that was lost lasts a day at most.
